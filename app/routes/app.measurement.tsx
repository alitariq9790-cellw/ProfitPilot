import type { ActionFunctionArgs, LoaderFunctionArgs } from "react-router";
import { Form, redirect, useLoaderData } from "react-router";
import { authenticate } from "../shopify.server";
import prisma from "../db.server";
import { buildDailyRevenueSeries, detectDailySpikes, evaluateMmmDecisionReadiness, mergeDailySpend, validateCurrentOrderRevenue, fitBayesianRidge, solve, transformSpendWithAdstock } from "../lib/mmm.server";
import { recalculateGeoSnapshot } from "../lib/geo-snapshot.server";

const ORDERS_QUERY = `#graphql
  query MeasurementOrders($after: String, $query: String!) {
    orders(first: 100, after: $after, sortKey: CREATED_AT, reverse: false, query: $query) {
      edges { cursor node {
        id
        createdAt
        currentTotalPriceSet { shopMoney { amount currencyCode } }
        shippingAddress { countryCodeV2 provinceCode }
      } }
      pageInfo { hasNextPage endCursor }
    }
    shop { currencyCode }
  }
`;

type DailyOrder = { date: string; revenue: number; region: string };
type SpendPoint = { date: string; channel: string; spend: number };

function dayKey(date: Date) { return date.toISOString().slice(0, 10); }
function parseDate(value: string | null, fallback: Date) {
  if (!value || !/^\d{4}-\d{2}-\d{2}$/.test(value)) return fallback;
  const date = new Date(value + "T00:00:00.000Z");
  return Number.isFinite(date.getTime()) && date.toISOString().slice(0, 10) === value ? date : fallback;
}
function canonicalChannel(value: string) {
  const channel = value.toLowerCase().replace(/\s+ads?$/i, "").trim();
  if (channel.includes("facebook") || channel.includes("instagram") || channel === "meta") return "Meta";
  if (channel.includes("google")) return "Google";
  if (channel.includes("tiktok")) return "TikTok";
  if (channel.includes("pinterest")) return "Pinterest";
  if (channel.includes("snap")) return "Snapchat";
  if (channel.includes("amazon")) return "Amazon";
  return channel ? channel.charAt(0).toUpperCase() + channel.slice(1) : "Other";
}
function posteriorPredictiveScale(row: number[], precision: number[][], varianceScale: number) {
  const solved = solve(precision, row);
  if (!solved) return null;
  const leverage = row.reduce((sum, value, index) => sum + value * solved[index], 0);
  return Math.sqrt(Math.max(0, varianceScale * (1 + leverage)));
}
function residualAutocorrelation(values: number[], lag: number) {
  if (lag < 1 || values.length <= lag + 2) return null;
  const mean = values.reduce((sum, value) => sum + value, 0) / values.length;
  const denominator = values.reduce((sum, value) => sum + (value - mean) ** 2, 0);
  if (denominator <= 1e-12) return null;
  const numerator = values.slice(lag).reduce((sum, value, index) => sum + (value - mean) * (values[index] - mean), 0);
  return numerator / denominator;
}
function studentT95Critical(df: number) {
  // Cornish-Fisher expansion around the two-sided 97.5% normal quantile.
  const z = 1.959963984540054;
  const v = Math.max(1, df);
  const z2 = z * z, z3 = z2 * z, z5 = z3 * z2, z7 = z5 * z2;
  return z + (z3 + z) / (4 * v) + (5 * z5 + 16 * z3 + 3 * z) / (96 * v ** 2) + (3 * z7 + 19 * z5 + 17 * z3 - 15 * z) / (384 * v ** 3);
}
function money(value: number, currency: string) {
  return new Intl.NumberFormat("en-US", { style: "currency", currency, maximumFractionDigits: 0 }).format(value);
}
function projectSimplex(values: number[]) {
  const sorted = [...values].sort((a, b) => b - a);
  let cumulative = 0, rho = 0;
  for (let i = 0; i < sorted.length; i++) { cumulative += sorted[i]; if (sorted[i] - (cumulative - 1) / (i + 1) > 0) rho = i + 1; }
  const theta = (sorted.slice(0, rho).reduce((sum, value) => sum + value, 0) - 1) / Math.max(1, rho);
  return values.map((value) => Math.max(0, value - theta));
}
function fitSyntheticWeights(treated: number[], controls: number[][]) {
  if (!controls.length || !treated.length || controls.some((series) => series.length !== treated.length)) return null;
  let weights = controls.map(() => 1 / controls.length);
  const lipschitzBound = 2 * controls.reduce((sum, series) => sum + series.reduce((inner, value) => inner + value * value, 0) / treated.length, 0);
  const stepSize = 1 / Math.max(1, lipschitzBound);
  for (let iteration = 0; iteration < 3000; iteration++) {
    const prediction = treated.map((_, day) => controls.reduce((sum, series, index) => sum + series[day] * weights[index], 0));
    const gradient = controls.map((series) => 2 * series.reduce((sum, value, day) => sum + value * (prediction[day] - treated[day]), 0) / treated.length);
    const nextWeights = projectSimplex(weights.map((weight, index) => weight - stepSize * gradient[index]));
    const movement = Math.sqrt(nextWeights.reduce((sum, weight, index) => sum + (weight - weights[index]) ** 2, 0));
    weights = nextWeights;
    if (movement < 1e-9) break;
  }
  const fitted = treated.map((_, day) => controls.reduce((sum, series, index) => sum + series[day] * weights[index], 0));
  const rmspe = Math.sqrt(treated.reduce((sum, value, day) => sum + (value - fitted[day]) ** 2, 0) / treated.length);
  return { weights, rmspe };
}
function combinations<T>(items: T[], size: number): T[][] {
  const result: T[][] = [];
  const visit = (start: number, chosen: T[]) => {
    if (chosen.length === size) { result.push([...chosen]); return; }
    for (let i = start; i <= items.length - (size - chosen.length); i++) visit(i + 1, [...chosen, items[i]]);
  };
  visit(0, []);
  return result;
}
function splitRegions(value: string | null) {
  return [...new Set((value ?? "").split(",").map((item) => item.trim().toUpperCase()).filter((item) => /^[A-Z]{2}-[A-Z0-9-]{1,8}$/.test(item)))];
}

 
export const action = async ({ request }: ActionFunctionArgs) => {
  const { admin, session } = await authenticate.admin(request);
  const form = await request.formData();
  const intent = String(form.get("intent") ?? "");
  if (intent === "create-experiment") {
    const name = String(form.get("name") ?? "").trim().slice(0, 100);
    const treatment = splitRegions(String(form.get("treatment") ?? ""));
    const control = splitRegions(String(form.get("control") ?? ""));
    const startValue = String(form.get("postStart") ?? "");
    const endValue = String(form.get("postEnd") ?? "");
    const preDays = Math.min(90, Math.max(14, Number(form.get("preDays")) || 28));
    const start = parseDate(startValue, new Date("invalid"));
    const end = parseDate(endValue, new Date("invalid"));
    const unique = new Set([...treatment, ...control]);
    if (!name || !treatment.length || !control.length || unique.size !== treatment.length + control.length ||
        !Number.isFinite(start.getTime()) || !Number.isFinite(end.getTime()) || end < start ||
        start > new Date() || end > new Date()) {
      throw new Response("Enter a name, distinct treatment/control regions, and valid past test dates.", { status: 400 });
    }
    await prisma.geoExperiment.create({
      data: { shop: session.shop, name, treatment, control, postStart: start, postEnd: end, preDays, status: "planned" },
    });
    return redirect("/app/measurement");
  }
  if (intent === "save-result-snapshot") {
    const experimentId = String(form.get("experimentId") ?? "");
    if (!experimentId) throw new Response("A saved experiment is required.", { status: 400 });
    const experiment = await prisma.geoExperiment.findFirst({
      where: { id: experimentId, shop: session.shop },
      select: { id: true, treatment: true, control: true, postStart: true, postEnd: true, preDays: true },
    });
    if (!experiment) throw new Response("Experiment not found.", { status: 404 });
    const treatment = experiment.treatment as string[];
    const control = experiment.control as string[];
    const postStartValue = dayKey(experiment.postStart);
    const postEndValue = dayKey(experiment.postEnd);
    const preStartDate = new Date(experiment.postStart);
    preStartDate.setUTCDate(preStartDate.getUTCDate() - experiment.preDays);
    const preStartValue = dayKey(preStartDate);
    const since = new Date(Date.now() - 365 * 86400000);
    if (preStartDate < since || experiment.postEnd > new Date()) {
      throw new Response("This experiment is outside the available 365-day Shopify measurement window.", { status: 400 });
    }
    const query = `created_at:>=${since.toISOString()}`;
    const orders: DailyOrder[] = [];
    let after: string | null = null, hasNext = true, scanned = 0, currency = "USD";
    while (hasNext && scanned < 10000) {
      const response: { json: () => Promise<any> } = await admin.graphql(ORDERS_QUERY, { variables: { after, query } });
      const body: any = await response.json();
      if (body.errors?.length) throw new Response("Shopify order scan failed: " + body.errors.map((error: { message: string }) => error.message).join("; "), { status: 502 });
      currency = body.data?.shop?.currencyCode ?? currency;
      for (const edge of body.data?.orders?.edges ?? []) {
        const order = edge.node;
        const rawAmount = order.currentTotalPriceSet?.shopMoney?.amount;
        const amount = rawAmount === null || rawAmount === undefined ? Number.NaN : Number(rawAmount);
        const revenue = validateCurrentOrderRevenue(amount);
        if (revenue === null) throw new Response("Snapshot not saved: Shopify returned an invalid order revenue value.", { status: 422 });
        const country = order.shippingAddress?.countryCodeV2 ?? "";
        const province = order.shippingAddress?.provinceCode ?? "";
        orders.push({ date: dayKey(new Date(order.createdAt)), revenue, region: country && province ? `${country}-${province}`.toUpperCase() : "" });
        scanned++;
      }
      hasNext = Boolean(body.data?.orders?.pageInfo?.hasNextPage);
      after = body.data?.orders?.pageInfo?.endCursor ?? null;
      if (!after && hasNext) throw new Response("Shopify order pagination stopped unexpectedly.", { status: 502 });
    }
    if (hasNext) throw new Response("Snapshot not saved: Shopify order scan exceeded 10,000 orders and is incomplete.", { status: 409 });
    let recalculated: ReturnType<typeof recalculateGeoSnapshot>;
    try {
      recalculated = recalculateGeoSnapshot({
        orders, treatment, control, preStart: preStartValue, postStart: postStartValue,
        postEnd: postEndValue, preDays: experiment.preDays,
      });
    } catch (error) {
      throw new Response(error instanceof Error ? error.message : "Unable to recalculate experiment.", { status: 400 });
    }
    await prisma.geoExperimentRun.create({
      data: { shop: session.shop, experimentId, result: recalculated, currency, source: "server_recalculated" },
    });
    return redirect("/app/measurement");
  }
  if (intent === "update-status") {
    const id = String(form.get("id") ?? "");
    const status = String(form.get("status") ?? "");
    if (!id || !["planned", "running", "completed", "archived"].includes(status)) {
      throw new Response("Invalid experiment status update.", { status: 400 });
    }
    const existing = await prisma.geoExperiment.findFirst({ where: { id, shop: session.shop }, select: { id: true, status: true } });
    if (!existing) throw new Response("Experiment not found.", { status: 404 });
    const now = new Date();
    await prisma.geoExperiment.update({
      where: { id: existing.id },
      data: {
        status,
        ...(status === "running" && !["running", "completed"].includes(existing.status) ? { startedAt: now } : {}),
        ...(status === "completed" ? { completedAt: now } : {}),
      },
    });
    return redirect("/app/measurement");
  }
  throw new Response("Unsupported measurement action.", { status: 400 });
};

export const loader = async ({ request }: LoaderFunctionArgs) => {
  const { admin, session } = await authenticate.admin(request);
  const url = new URL(request.url);
  const now = new Date();
  const today = dayKey(now);
  const defaultStart = new Date(now.getTime()); defaultStart.setUTCDate(defaultStart.getUTCDate() - 28);
  const postStart = parseDate(url.searchParams.get("postStart"), defaultStart);
  const postEnd = parseDate(url.searchParams.get("postEnd"), now);
  const preDays = Math.min(90, Math.max(14, Number(url.searchParams.get("preDays")) || 28));
  const treatment = splitRegions(url.searchParams.get("treatment"));
  const control = splitRegions(url.searchParams.get("control"));
  const measurementImport = await prisma.measurementImport.findUnique({ where: { shop: session.shop } });
  const importedData = measurementImport?.data as {
    dailyOrders?: DailyOrder[]; dailySpend?: { date: string; channel: string; spend: number }[];
    orderCount?: number; warnings?: string[];
  } | null;
  const anchor = measurementImport ? new Date(measurementImport.endDate) : now;
  const since = new Date(anchor.getTime()); since.setUTCDate(since.getUTCDate() - 364);
  const query = `created_at:>=${since.toISOString()}`;
  const orders: DailyOrder[] = [];
  let after: string | null = null, hasNext = true, scanned = 0, currency = measurementImport?.currency ?? "USD";
  if (measurementImport && importedData?.dailyOrders?.length) {
    orders.push(...importedData.dailyOrders);
    hasNext = false;
  } else {
    while (hasNext && scanned < 10000) {
      const response: { json: () => Promise<any> } = await admin.graphql(ORDERS_QUERY, { variables: { after, query } });
      const body: any = await response.json();
      if (body.errors?.length) throw new Error(body.errors.map((error: { message: string }) => error.message).join("; "));
      currency = body.data?.shop?.currencyCode ?? currency;
      for (const edge of body.data?.orders?.edges ?? []) {
        const order = edge.node;
        const rawAmount = order.currentTotalPriceSet?.shopMoney?.amount;
        const amount = rawAmount === null || rawAmount === undefined ? Number.NaN : Number(rawAmount);
        const netRevenue = validateCurrentOrderRevenue(amount);
        if (netRevenue === null) throw new Error("Shopify returned an invalid order revenue value; measurement was stopped to avoid treating missing revenue as zero.");
        const country = order.shippingAddress?.countryCodeV2 ?? "";
        const province = order.shippingAddress?.provinceCode ?? "";
        orders.push({ date: dayKey(new Date(order.createdAt)), revenue: netRevenue, region: country && province ? `${country}-${province}`.toUpperCase() : "" });
        scanned++;
      }
      hasNext = Boolean(body.data?.orders?.pageInfo?.hasNextPage);
      after = body.data?.orders?.pageInfo?.endCursor ?? null;
      if (!after && hasNext) throw new Error("Shopify order pagination stopped unexpectedly.");
    }
  }

  const savedExperiments = await prisma.geoExperiment.findMany({ where: { shop: session.shop }, orderBy: { updatedAt: "desc" }, take: 50 });
  const savedRuns = savedExperiments.length ? await prisma.geoExperimentRun.findMany({
    where: { shop: session.shop, experimentId: { in: savedExperiments.map((experiment: any) => experiment.id) } },
    orderBy: { createdAt: "desc" }, take: 100,
  }) : [];
  const savedExperimentsWithRuns = savedExperiments.map((experiment: any) => ({
    ...experiment, runs: savedRuns.filter((run: any) => run.experimentId === experiment.id),
  }));
  let mergedSpend: ReturnType<typeof mergeDailySpend>;
  let spendPoints: SpendPoint[];
  if (measurementImport && importedData?.dailySpend?.length) {
    spendPoints = importedData.dailySpend.map((point) => ({ date: point.date, channel: canonicalChannel(point.channel), spend: point.spend }));
    mergedSpend = { points: spendPoints.map((point) => ({ date: point.date, channel: point.channel, amount: point.spend })), invalidRows: 0, manualRowsOverridden: 0 };
  } else {
    const [providerSpend, manualSpend] = await Promise.all([
      prisma.adSpendDaily.findMany({ where: { shop: session.shop, spendDate: { gte: since }, currency } }),
      prisma.marketingSpend.findMany({ where: { shop: session.shop, spendDate: { gte: since } } }),
    ]);
    mergedSpend = mergeDailySpend(
      providerSpend.map((item: any) => ({ date: dayKey(item.spendDate), channel: canonicalChannel(item.provider), amount: Number(item.spend) })),
      manualSpend.map((item: any) => ({ date: dayKey(item.spendDate), channel: canonicalChannel(item.channel), amount: Number(item.amount) })),
    );
    spendPoints = mergedSpend.points.map((point) => ({ date: point.date, channel: point.channel, spend: point.amount }));
  }


  const allDates: string[] = [];
  for (let offset = 364; offset >= 0; offset--) { const date = new Date(anchor.getTime()); date.setUTCDate(date.getUTCDate() - offset); allDates.push(dayKey(date)); }
  const holdoutStart = Math.floor(allDates.length * 0.8);
  const trainingEndDate = allDates[holdoutStart] ?? today;
  const channelNames = [...new Set(spendPoints.map((point) => point.channel))];
  const channels = channelNames.filter((channel) => spendPoints.filter((point) => point.channel === channel && point.date < trainingEndDate && point.spend > 0).length >= 14).slice(0, 6);
  const spendLookup = new Map(spendPoints.map((point) => [`${point.date}::${point.channel}`, point.spend]));
  const target = buildDailyRevenueSeries(allDates, orders);
  if (!target) throw new Error("MMM daily revenue series contains invalid dates or values.");
  const innerTrainEnd = Math.max(90, Math.floor(holdoutStart * 0.8));
  const adstockCandidates = [0.1, 0.3, 0.5, 0.7, 0.9];
  const transformChannel = (channel: string, decay: number, scaleEnd: number) => {
    const dailySpend = allDates.map((date) => spendLookup.get(`${date}::${channel}`) ?? 0);
    return transformSpendWithAdstock(dailySpend, decay, scaleEnd) ?? [];
  };
  const baseline = new Map(channels.map((channel) => [channel, transformChannel(channel, 0.5, innerTrainEnd)]));
  const modelChannels = channels.filter((channel) => {
    const values = baseline.get(channel) ?? [];
    return values.slice(0, holdoutStart).filter((value) => value > 0).length >= 14 && Math.max(...values.slice(0, holdoutStart)) > 0;
  });
  const makeFeatureRows = (transforms: Map<string, number[]>) => allDates.map((date, index) => {
    const trend = index / Math.max(1, allDates.length - 1);
    const weekday = new Date(date + "T00:00:00.000Z").getUTCDay();
    const annualPhase = 2 * Math.PI * index / 365.25;
    return [1, trend, Math.sin(annualPhase), Math.cos(annualPhase), ...Array.from({ length: 6 }, (_, day) => weekday === day + 1 ? 1 : 0), ...modelChannels.map((channel) => transforms.get(channel)?.[index] ?? 0)];
  });
  // Use expanding-window rolling-origin folds wholly inside the 80% training period.
  // Each fold learns spend scaling and coefficients from its past only, then scores
  // the next 14 days. The final 20% holdout is never used for tuning.
  const validationDays = 14;
  const latestOrigin = holdoutStart - validationDays;
  const foldOrigins = [latestOrigin - 2 * validationDays, latestOrigin - validationDays, latestOrigin]
    .filter((origin) => origin >= 90);
  const rollingFolds = foldOrigins.map((trainEnd) => ({
    trainEnd,
    validationEnd: Math.min(holdoutStart, trainEnd + validationDays),
  })).filter((fold) => fold.validationEnd > fold.trainEnd);
  const selectedAdstockByChannel = new Map(modelChannels.map((channel) => [channel, 0.5]));
  const validationScore = (decays: Map<string, number>) => {
    let absoluteError = 0;
    let absoluteActual = 0;
    let scoredDays = 0;
    for (const fold of rollingFolds) {
      const foldTransforms = new Map(modelChannels.map((channel) => [
        channel,
        transformChannel(channel, decays.get(channel) ?? 0.5, fold.trainEnd),
      ]));
      const foldRows = makeFeatureRows(foldTransforms);
      const foldFit = fitBayesianRidge(foldRows.slice(0, fold.trainEnd), target.slice(0, fold.trainEnd));
      if (!foldFit) continue;
      for (let index = fold.trainEnd; index < fold.validationEnd; index++) {
        const actual = target[index] ?? 0;
        const predicted = foldRows[index].reduce((sum, value, column) => sum + value * foldFit.beta[column], 0);
        absoluteError += Math.abs(actual - predicted);
        absoluteActual += Math.abs(actual);
        scoredDays++;
      }
    }
    return scoredDays && absoluteActual > 0 ? absoluteError / absoluteActual * 100 : null;
  };
  let adstockValidationWape = validationScore(selectedAdstockByChannel);
  // Coordinate descent tunes one channel at a time against the pooled rolling-fold
  // error. Two passes provide a deterministic refinement without holdout leakage.
  for (let pass = 0; pass < 2; pass++) {
    for (const channel of modelChannels) {
      let bestDecay = selectedAdstockByChannel.get(channel) ?? 0.5;
      let bestScore = adstockValidationWape;
      for (const decay of adstockCandidates) {
        const candidateDecays = new Map(selectedAdstockByChannel);
        candidateDecays.set(channel, decay);
        const score = validationScore(candidateDecays);
        if (score !== null && (bestScore === null || score < bestScore - 1e-8)) {
          bestScore = score;
          bestDecay = decay;
        }
      }
      selectedAdstockByChannel.set(channel, bestDecay);
      adstockValidationWape = validationScore(selectedAdstockByChannel);
    }
  }
  const adstockValidationFolds = rollingFolds.length;
  const transformed = new Map(modelChannels.map((channel) => [channel, transformChannel(channel, selectedAdstockByChannel.get(channel) ?? 0.5, holdoutStart)]));
  const selectedAdstock = modelChannels.length
    ? modelChannels.reduce((sum, channel) => sum + (selectedAdstockByChannel.get(channel) ?? 0.5), 0) / modelChannels.length
    : 0.5;
  const featureRows = makeFeatureRows(transformed);
  const revenueDays = target.filter((value) => value > 0).length;
  const fit = modelChannels.length ? fitBayesianRidge(featureRows, target) : null;
  const trainingFit = modelChannels.length ? fitBayesianRidge(featureRows.slice(0, holdoutStart), target.slice(0, holdoutStart)) : null;
  const holdoutFeatures = featureRows.slice(holdoutStart);
  const holdoutTarget = target.slice(holdoutStart);
  const holdoutPredictions = trainingFit ? holdoutFeatures.map((row) => row.reduce((sum, value, index) => sum + value * trainingFit.beta[index], 0)) : [];
  const holdoutScales = trainingFit ? holdoutFeatures.map((row) => posteriorPredictiveScale(row, trainingFit.precision, trainingFit.predictiveVarianceScale)) : [];
  const holdoutCritical = trainingFit ? studentT95Critical(trainingFit.posteriorDf) : 0;
  const holdoutCovered = trainingFit ? holdoutTarget.filter((value, index) => {
    const scale = holdoutScales[index];
    return scale !== null && scale !== undefined && Math.abs(value - holdoutPredictions[index]) <= holdoutCritical * scale;
  }).length : 0;
  const holdoutCoverage = trainingFit && holdoutTarget.length ? holdoutCovered / holdoutTarget.length * 100 : null;
  const holdoutIntervalWidth = trainingFit && holdoutScales.length && holdoutScales.every((value) => value !== null) ? holdoutScales.reduce((sum, value) => sum + holdoutCritical * 2 * (value ?? 0), 0) / holdoutScales.length : null;
  const holdoutResiduals = holdoutTarget.map((value, index) => value - (holdoutPredictions[index] ?? 0));
  const residualMean = holdoutResiduals.reduce((sum, value) => sum + value, 0) / Math.max(1, holdoutResiduals.length);
  const residualLagOne = residualAutocorrelation(holdoutResiduals, 1);
  const residualLagSeven = residualAutocorrelation(holdoutResiduals, 7);
  const holdoutMean = holdoutTarget.reduce((sum, value) => sum + value, 0) / Math.max(1, holdoutTarget.length);
  const residualBiasPercent = holdoutMean > 0 ? residualMean / holdoutMean * 100 : null;
  const holdoutTotal = holdoutTarget.reduce((sum, value) => sum + (value - holdoutMean) ** 2, 0);
  const holdoutResidual = holdoutTarget.reduce((sum, value, index) => sum + (value - (holdoutPredictions[index] ?? 0)) ** 2, 0);
  const holdoutR2 = trainingFit && holdoutTotal > 0 ? 1 - holdoutResidual / holdoutTotal : null;
  const holdoutWape = trainingFit ? holdoutTarget.reduce((sum, value, index) => sum + Math.abs(value - (holdoutPredictions[index] ?? 0)), 0) / Math.max(1, holdoutTarget.reduce((sum, value) => sum + Math.abs(value), 0)) * 100 : null;
  // Compare MMM against simple forecasts on exactly the same untouched holdout.
  // Weekly seasonal-naive uses the prior week's actual value; mean baseline uses
  // training-period revenue only. These are predictive benchmarks, not causal tests.
  const holdoutDenominator = Math.max(1, holdoutTarget.reduce((sum, value) => sum + Math.abs(value), 0));
  const trainingMeanRevenue = trainingFit ? target.slice(0, holdoutStart).reduce((sum, value) => sum + value, 0) / Math.max(1, holdoutStart) : null;
  const weeklyNaivePairs = holdoutTarget.map((actual, index) => ({ actual, predicted: index + holdoutStart >= 7 ? target[index + holdoutStart - 7] : null })).filter((item): item is { actual: number; predicted: number } => item.predicted !== null);
  const weeklyNaiveWape = weeklyNaivePairs.length ? weeklyNaivePairs.reduce((sum, item) => sum + Math.abs(item.actual - item.predicted), 0) / Math.max(1, weeklyNaivePairs.reduce((sum, item) => sum + Math.abs(item.actual), 0)) * 100 : null;
  const trainingMeanWape = trainingMeanRevenue === null ? null : holdoutTarget.reduce((sum, value) => sum + Math.abs(value - trainingMeanRevenue), 0) / holdoutDenominator * 100;
  const baselineCandidates = [weeklyNaiveWape, trainingMeanWape].filter((value): value is number => value !== null && Number.isFinite(value));
  const bestBaselineWape = baselineCandidates.length ? Math.min(...baselineCandidates) : null;
  const mmmBeatsBaseline = holdoutWape !== null && bestBaselineWape !== null ? holdoutWape < bestBaselineWape : null;
  const baselineImprovementPercent = holdoutWape !== null && bestBaselineWape !== null && bestBaselineWape > 0 ? (bestBaselineWape - holdoutWape) / bestBaselineWape * 100 : null;
  // Variance inflation factors are computed from standardized training-only predictors,
  // including trend, seasonal, weekday and channel-spend controls.
  const predictorColumns = featureRows.slice(0, holdoutStart).length
    ? featureRows[0].slice(1).map((_, columnIndex) => featureRows.slice(0, holdoutStart).map((row) => row[columnIndex + 1]))
    : [];
  const predictorMeans = predictorColumns.map((values) => values.reduce((sum, value) => sum + value, 0) / Math.max(1, values.length));
  const predictorScales = predictorColumns.map((values, index) => Math.sqrt(values.reduce((sum, value) => sum + (value - predictorMeans[index]) ** 2, 0) / Math.max(1, values.length)));
  const predictorCorrelation = predictorColumns.map((values, rowIndex) => predictorColumns.map((other, columnIndex) => {
    if (predictorScales[rowIndex] <= 1e-10 || predictorScales[columnIndex] <= 1e-10) return rowIndex === columnIndex ? 1 : 0;
    return values.reduce((sum, value, index) => sum + ((value - predictorMeans[rowIndex]) / predictorScales[rowIndex]) * ((other[index] - predictorMeans[columnIndex]) / predictorScales[columnIndex]), 0) / Math.max(1, values.length);
  }));
  const predictorVifs = predictorCorrelation.map((_, index) => {
    const regularized = predictorCorrelation.map((row, rowIndex) => row.map((value, columnIndex) => value + (rowIndex === columnIndex ? 1e-8 : 0)));
    const unit = Array.from({ length: predictorCorrelation.length }, (_, item) => item === index ? 1 : 0);
    const inverseColumn = solve(regularized, unit);
    return inverseColumn && Number.isFinite(inverseColumn[index]) ? Math.max(1, inverseColumn[index]) : null;
  });
  const channelVifs = modelChannels.map((_, index) => predictorVifs[9 + index] ?? null);
  // Refit the training data under weaker/stronger coefficient shrinkage.
  // This is a model-assumption diagnostic, not a confidence interval.
  const sensitivityFits = [4, 8, 16].map((precision) =>
    precision === 8 ? trainingFit : fitBayesianRidge(featureRows.slice(0, holdoutStart), target.slice(0, holdoutStart), precision)
  );
  const priorSensitivity = modelChannels.map((channel, index) => {
    const exposure = (transformed.get(channel) ?? []).slice(0, holdoutStart).reduce((sum, value) => sum + value, 0);
    const estimates = sensitivityFits
      .filter((candidate): candidate is NonNullable<typeof candidate> => Boolean(candidate))
      .map((candidate) => candidate.beta[10 + index] * exposure)
      .filter(Number.isFinite);
    const low = estimates.length ? Math.min(...estimates) : null;
    const high = estimates.length ? Math.max(...estimates) : null;
    const baseline = trainingFit ? trainingFit.beta[10 + index] * exposure : 0;
    const denominator = Math.max(Math.abs(baseline), Math.abs(low ?? 0), Math.abs(high ?? 0), 1);
    return { channel, low, high, rangePercent: low === null || high === null ? null : (high - low) / denominator * 100 };
  });
  const unstablePriorChannels = priorSensitivity.filter((item) => item.rangePercent !== null && item.rangePercent >= 25);
  // Moving-block bootstrap preserves short-range dependence better than resampling
  // individual days. Resampling and refitting use training rows only; this is an
  // empirical sensitivity range, not a causal interval or a substitute for holdout.
  const bootstrapReplicates = 80;
  const bootstrapBlockLength = 7;
  const bootstrapContributions = modelChannels.map(() => [] as number[]);
  const trainingRows = featureRows.slice(0, holdoutStart);
  const trainingTargets = target.slice(0, holdoutStart);
  if (trainingRows.length > 90 && trainingFit) {
    let randomState = (trainingRows.length * 7919 + modelChannels.length * 104729) >>> 0;
    const randomIndex = (max: number) => {
      randomState = (1664525 * randomState + 1013904223) >>> 0;
      return Math.floor((randomState / 4294967296) * max);
    };
    for (let replicate = 0; replicate < bootstrapReplicates; replicate++) {
      const sampledIndices: number[] = [];
      while (sampledIndices.length < trainingRows.length) {
        const start = randomIndex(trainingRows.length);
        for (let offset = 0; offset < bootstrapBlockLength && sampledIndices.length < trainingRows.length; offset++) {
          sampledIndices.push((start + offset) % trainingRows.length);
        }
      }
      const sampledFit = fitBayesianRidge(
        sampledIndices.map((index) => trainingRows[index]),
        sampledIndices.map((index) => trainingTargets[index])
      );
      if (!sampledFit) continue;
      modelChannels.forEach((_, channelIndex) => {
        const exposure = (transformed.get(modelChannels[channelIndex]) ?? []).slice(0, holdoutStart).reduce((sum, value) => sum + value, 0);
        const estimate = sampledFit.beta[10 + channelIndex] * exposure;
        if (Number.isFinite(estimate)) bootstrapContributions[channelIndex].push(estimate);
      });
    }
  }
  const quantile = (values: number[], probability: number) => {
    if (!values.length) return null;
    const sorted = [...values].sort((a, b) => a - b);
    const position = (sorted.length - 1) * probability;
    const lowerIndex = Math.floor(position);
    const upperIndex = Math.ceil(position);
    return sorted[lowerIndex] + (sorted[upperIndex] - sorted[lowerIndex]) * (position - lowerIndex);
  };
  const bootstrapSummary = modelChannels.map((channel, index) => {
    const values = bootstrapContributions[index];
    const low = quantile(values, 0.025);
    const high = quantile(values, 0.975);
    const positiveShare = values.length ? values.filter((value) => value > 0).length / values.length * 100 : null;
    return { channel, low, high, replicates: values.length, positiveShare };
  });
  // Refit at three historical cutoffs. Each cutoff independently learns its spend
  // scaling from that prefix only, then compares channel contribution rankings with
  // the full training-window ranking. This is a stability diagnostic, not a forecast.
  const stabilityCutoffs = [...new Set([0.6, 0.7, 0.8]
    .map((fraction) => Math.floor(allDates.length * fraction))
    .filter((cutoff) => cutoff >= 90 && cutoff < holdoutStart))].sort((a, b) => a - b);
  const fullTrainingRanks = new Map([...modelChannels]
    .sort((a, b) => {
      const exposureA = (transformed.get(a) ?? []).slice(0, holdoutStart).reduce((sum, value) => sum + value, 0);
      const exposureB = (transformed.get(b) ?? []).slice(0, holdoutStart).reduce((sum, value) => sum + value, 0);
      return (trainingFit?.beta[10 + modelChannels.indexOf(b)] ?? 0) * exposureB - (trainingFit?.beta[10 + modelChannels.indexOf(a)] ?? 0) * exposureA;
    })
    .map((channel, index) => [channel, index + 1]));
  const stabilityRanks = new Map(modelChannels.map((channel) => [channel, [] as number[]]));
  const stabilityChanges = new Map(modelChannels.map((channel) => [channel, [] as number[]]));
  let stabilityWindows = 0;
  for (const cutoff of stabilityCutoffs) {
    const cutoffTransforms = new Map(modelChannels.map((channel) => [
      channel,
      transformChannel(channel, selectedAdstockByChannel.get(channel) ?? 0.5, cutoff),
    ]));
    const cutoffRows = makeFeatureRows(cutoffTransforms).slice(0, cutoff);
    const cutoffFit = fitBayesianRidge(cutoffRows, target.slice(0, cutoff));
    if (!cutoffFit) continue;
    stabilityWindows++;
    const estimates = modelChannels.map((channel, index) => ({
      channel,
      contribution: cutoffFit.beta[10 + index] * (cutoffTransforms.get(channel) ?? []).slice(0, cutoff).reduce((sum, value) => sum + value, 0),
    }));
    const ranked = [...estimates].sort((a, b) => b.contribution - a.contribution);
    ranked.forEach((item, index) => {
      stabilityRanks.get(item.channel)?.push(index + 1);
      stabilityChanges.get(item.channel)?.push(item.contribution);
    });
  }
  const stabilitySummary = modelChannels.map((channel) => {
    const ranks = stabilityRanks.get(channel) ?? [];
    const changes = stabilityChanges.get(channel) ?? [];
    const fullRank = fullTrainingRanks.get(channel) ?? null;
    const rankRange = ranks.length ? Math.max(...ranks) - Math.min(...ranks) : null;
    const rankMatch = fullRank !== null && ranks.length ? ranks.filter((rank) => rank === fullRank).length / ranks.length * 100 : null;
    const minContribution = changes.length ? Math.min(...changes) : null;
    const maxContribution = changes.length ? Math.max(...changes) : null;
    const scale = Math.max(1, Math.abs(minContribution ?? 0), Math.abs(maxContribution ?? 0));
    const contributionRangePercent = minContribution === null || maxContribution === null ? null : (maxContribution - minContribution) / scale * 100;
    return { channel, fullRank, rankRange, rankMatch, contributionRangePercent, windows: ranks.length };
  });
  const unstableRankingChannels = stabilitySummary.filter((item) => item.rankRange !== null && item.rankRange >= 2);
  const bootstrapUncertainChannels = bootstrapSummary.filter((item) => {
    if (item.positiveShare === null || item.low === null || item.high === null) return false;
    const crossesZero = item.low <= 0 && item.high >= 0;
    const weakSign = item.positiveShare >= 30 && item.positiveShare <= 70;
    return crossesZero || weakSign;
  });
  // Report channel contributions only over the training window and use the
  // training-only posterior. The final 20% holdout is reserved for evaluation
  // and must not influence channel contribution, rank, or contribution/spend.
  const channelResults = trainingFit ? modelChannels.map((channel, index) => {
    const trainingExposure = (transformed.get(channel) ?? []).slice(0, holdoutStart).reduce((sum, value) => sum + value, 0);
    const contribution = trainingFit.beta[10 + index] * trainingExposure;
    const totalSpend = spendPoints.filter((point) => point.channel === channel && point.date < trainingEndDate).reduce((sum, point) => sum + point.spend, 0);
    const critical = studentT95Critical(trainingFit.posteriorDf);
    const uncertainty = critical * (trainingFit.betaScale[10 + index] ?? 0) * trainingExposure;
    return { channel, contribution, lower: contribution - uncertainty, upper: contribution + uncertainty, spend: totalSpend, roas: totalSpend > 0 ? contribution / totalSpend : null, vif: channelVifs[index], adstockDecay: selectedAdstockByChannel.get(channel) ?? 0.5, priorSensitivityPercent: priorSensitivity[index]?.rangePercent ?? null, bootstrapLow: bootstrapSummary[index]?.low ?? null, bootstrapHigh: bootstrapSummary[index]?.high ?? null, bootstrapReplicates: bootstrapSummary[index]?.replicates ?? 0, bootstrapPositiveShare: bootstrapSummary[index]?.positiveShare ?? null, stabilityRank: stabilitySummary[index]?.fullRank ?? null, stabilityRankRange: stabilitySummary[index]?.rankRange ?? null, stabilityRankMatch: stabilitySummary[index]?.rankMatch ?? null, stabilityWindows: stabilitySummary[index]?.windows ?? 0 };
  }).sort((a, b) => b.contribution - a.contribution) : [];
  const channelCorrelations: { first: string; second: string; correlation: number }[] = [];
  for (let first = 0; first < modelChannels.length; first++) for (let second = first + 1; second < modelChannels.length; second++) {
    const a = (transformed.get(modelChannels[first]) ?? []).slice(0, holdoutStart);
    const b = (transformed.get(modelChannels[second]) ?? []).slice(0, holdoutStart);
    const meanA = a.reduce((sum, value) => sum + value, 0) / Math.max(1, a.length);
    const meanB = b.reduce((sum, value) => sum + value, 0) / Math.max(1, b.length);
    const covariance = a.reduce((sum, value, index) => sum + (value - meanA) * (b[index] - meanB), 0);
    const varianceA = a.reduce((sum, value) => sum + (value - meanA) ** 2, 0);
    const varianceB = b.reduce((sum, value) => sum + (value - meanB) ** 2, 0);
    const correlation = varianceA > 0 && varianceB > 0 ? covariance / Math.sqrt(varianceA * varianceB) : null;
    if (correlation !== null && Math.abs(correlation) >= 0.85) channelCorrelations.push({ first: modelChannels[first], second: modelChannels[second], correlation });
  }
  const revenueSpikes = detectDailySpikes(allDates, target);
  const spendSpikes = modelChannels.flatMap((channel) => {
    const dailySpend = allDates.map((date) => spendLookup.get(`${date}::${channel}`) ?? 0);
    return detectDailySpikes(allDates, dailySpend).map((spike) => ({ ...spike, channel }));
  });
  const dataQualityDiagnostics = [
    ...(revenueSpikes.length ? [`Unusual revenue spikes detected on ${revenueSpikes.length} day(s); verify promotions, refunds, imports or one-off orders before interpreting channel effects.`] : []),
    ...(mergedSpend.invalidRows ? [`Ignored ${mergedSpend.invalidRows} invalid advertising spend row(s) with malformed dates, channels or amounts.`] : []),
    ...(mergedSpend.manualRowsOverridden ? [`Provider spend took precedence over ${mergedSpend.manualRowsOverridden} manual row(s) for the same date and channel.`] : []),
    ...(spendSpikes.length ? [`Unusual advertising spend spikes detected on ${spendSpikes.length} channel-day(s); verify campaign launches, currency and provider imports.`] : []),
  ];
  const modelAvailable = Boolean(!hasNext && fit && orders.length >= 90 && revenueDays >= 60 && modelChannels.length > 0);
  const { decisionReady, reasons: decisionReasons } = evaluateMmmDecisionReadiness({
    modelAvailable,
    mmmBeatsBaseline,
    baselineImprovementPercent,
    holdoutWape,
    holdoutCoverage,
    residualLagOne,
    residualLagSeven,
    residualBiasPercent,
    unstableRankingCount: unstableRankingChannels.length,
    bootstrapUncertainCount: bootstrapUncertainChannels.length,
    unstablePriorCount: unstablePriorChannels.length,
    highCorrelationCount: channelCorrelations.length,
    severeVifCount: channelVifs.filter((value) => value !== null && value >= 10).length,
    adstockValidationFolds,
    adstockValidationWape,
    dataQualityWarningCount: revenueSpikes.length + spendSpikes.length + mergedSpend.invalidRows + (measurementImport ? (importedData?.warnings?.length ?? 0) : 0),
  });
  const model = {
    available: modelAvailable,
    decisionReady,
    decisionReasons,
    days: allDates.length,
    orders: measurementImport?.orderCount ?? orders.length,
    r2: fit?.r2 ?? null,
    posteriorDf: fit?.posteriorDf ?? null,
    adstockDecay: selectedAdstock,
    adstockValidationWape,
    adstockValidationFolds,
    holdoutR2,
    holdoutWape,
    weeklyNaiveWape,
    trainingMeanWape,
    bestBaselineWape,
    mmmBeatsBaseline,
    baselineImprovementPercent,
    holdoutCoverage,
    holdoutIntervalWidth,
    residualLagOne,
    residualLagSeven,
    residualBiasPercent,
    diagnostics: [
      ...dataQualityDiagnostics,
      ...(measurementImport ? ["MMM is running on an imported historical dataset; verify source exports, timezone alignment, refund treatment and currency before interpreting results."] : []),
      ...(holdoutCoverage !== null && (holdoutCoverage < 85 || holdoutCoverage > 99) ? ["Prediction intervals are poorly calibrated on the holdout period; review model assumptions and uncertainty."] : []),
      ...(residualLagOne !== null && Math.abs(residualLagOne) >= 0.3 ? ["Meaningful one-day residual autocorrelation detected; independent daily errors may be unsuitable."] : []),
      ...(residualLagSeven !== null && Math.abs(residualLagSeven) >= 0.2 ? ["Weekly residual autocorrelation detected; weekday controls may not capture the full seasonal pattern."] : []),
      ...(residualBiasPercent !== null && Math.abs(residualBiasPercent) >= 10 ? ["Holdout predictions show material average bias relative to actual daily revenue."] : []),
      ...(holdoutWape !== null && holdoutWape >= 50 ? ["Holdout WAPE is high; treat channel contribution estimates as low-confidence."] : []),
      ...(mmmBeatsBaseline === false ? ["MMM does not outperform the best simple baseline on the untouched holdout; do not rely on its channel ranking for budget decisions."] : []),
      ...(mmmBeatsBaseline === true && baselineImprovementPercent !== null && baselineImprovementPercent < 5 ? ["MMM only marginally outperforms the best simple baseline on the holdout; incremental predictive value is weak."] : []),
      ...(unstableRankingChannels.length ? [`Channel contribution rankings shift by at least two positions across training windows: ${unstableRankingChannels.map((item) => item.channel).join(", ")}. Treat channel ordering as unstable.`] : []),
      ...(bootstrapUncertainChannels.length ? [`Block-bootstrap estimates frequently cross zero or have weak sign consistency for: ${bootstrapUncertainChannels.map((item) => item.channel).join(", ")}. Avoid interpreting these channel contributions as reliably positive or negative.`] : []),
      ...(unstablePriorChannels.length ? [`Channel contribution estimates change by at least 25% across prior precision settings: ${unstablePriorChannels.map((item) => item.channel).join(", ")}. Treat these estimates as prior-sensitive.`] : []),
      ...channelCorrelations.map((pair) => `${pair.first} and ${pair.second} spend are highly correlated (r=${pair.correlation.toFixed(2)}); separate channel contribution estimates may be unstable.`),
      ...modelChannels.flatMap((channel, index) => channelVifs[index] !== null && channelVifs[index] >= 5 ? [`${channel} has a training-period variance inflation factor of ${channelVifs[index]!.toFixed(1)}; its contribution estimate may be unstable after accounting for other model controls.`] : []),
    ],
    dataQuality: { revenueSpikes, spendSpikes },
    holdoutDays: holdoutTarget.length,
    channels: channelResults,
    predictedRevenue: fit ? fit.predictions.reduce((sum, value) => sum + value, 0) : 0,
    actualRevenue: target.reduce((sum, value) => sum + value, 0),
    note: hasNext ? "The Shopify order scan reached 10,000 orders. MMM estimates are hidden because the revenue input is incomplete; narrow the reporting window or use a store with fewer orders." : orders.length >= 90 && revenueDays >= 60 && fit ? "Bayesian ridge regression with a Gaussian coefficient prior and conjugate inverse-gamma noise prior. Controls include a linear trend, weekday effects and annual Fourier terms. Marginal 95% coefficient credible intervals use a Student-t critical value (Cornish-Fisher approximation) and are conditional on the specified model; they do not capture model misspecification or causal uncertainty. An 80/20 chronological holdout is reported separately." : "At least 90 Shopify orders, 60 revenue-active days and 14 active spend days per channel are needed before fitting the exploratory model.",
  };

  let geo: null | { available: boolean; treatment: string[]; control: string[]; preDays: number; preStart: string; postStart: string; postEnd: string; treatmentPre: number; treatmentPost: number; controlPre: number; controlPost: number; liftPerRegionDay: number; liftPercent: number | null; incrementalRevenue: number; postDays: number; permutationPValue: number | null; assignmentsTested: number; syntheticLiftPerRegionDay: number | null; syntheticIncrementalRevenue: number | null; syntheticPreRmspe: number | null; syntheticPlaceboPValue: number | null; syntheticPlacebosTested: number; syntheticPostPreRatio: number | null; minimumDetectableLift: number | null; minimumDetectableLiftPercent: number | null; preTrendGap: number; treatedPreTrend: number; controlPreTrend: number; syntheticWeights: number[]; preTrendGapPercent: number | null; preTrendStatus: "not_assessed" | "warning" | "no_obvious_drift"; note: string } = null;
  if (treatment.length && control.length) {
    const preStart = new Date(postStart.getTime()); preStart.setUTCDate(preStart.getUTCDate() - preDays);
    const geoTotals = new Map<string, number>();
    const regionDaily = new Map<string, number>();
    for (const order of orders) if (order.region) {
      const period = order.date >= dayKey(preStart) && order.date < dayKey(postStart) ? "pre" : order.date >= dayKey(postStart) && order.date <= dayKey(postEnd) ? "post" : "";
      if (period) {
        const key = `${order.region}::${period}`;
        geoTotals.set(key, (geoTotals.get(key) ?? 0) + order.revenue);
        const dailyKey = order.region + "::" + order.date;
        regionDaily.set(dailyKey, (regionDaily.get(dailyKey) ?? 0) + order.revenue);
      }
    }
    const average = (regions: string[], period: "pre" | "post", days: number) => regions.reduce((sum, region) => sum + (geoTotals.get(`${region}::${period}`) ?? 0), 0) / (regions.length * days);
    const postDays = Math.max(1, Math.floor((postEnd.getTime() - postStart.getTime()) / 86400000) + 1);
    const treatmentPre = average(treatment, "pre", preDays), treatmentPost = average(treatment, "post", postDays);
    const controlPre = average(control, "pre", preDays), controlPost = average(control, "post", postDays);
    const liftPerRegionDay = (treatmentPost - treatmentPre) - (controlPost - controlPre);
    const liftPercent = treatmentPre > 0 ? liftPerRegionDay / treatmentPre * 100 : null;
    const allRegions = [...new Set([...treatment, ...control])];
    const assignments = allRegions.length <= 12 ? combinations(allRegions, treatment.length) : [];
    let extreme = 0;
    for (const assignedTreatment of assignments) {
      const assignedSet = new Set(assignedTreatment);
      const assignedControl = allRegions.filter((region) => !assignedSet.has(region));
      const tPre = average(assignedTreatment, "pre", preDays), tPost = average(assignedTreatment, "post", postDays);
      const cPre = average(assignedControl, "pre", preDays), cPost = average(assignedControl, "post", postDays);
      const placeboLift = (tPost - tPre) - (cPost - cPre);
      if (Math.abs(placeboLift) >= Math.abs(liftPerRegionDay) - 1e-9) extreme++;
    }
    // Every eligible region-label assignment is enumerated, so use the exact finite-sample proportion.
    const permutationPValue = assignments.length ? extreme / assignments.length : null;
    const preDates = Array.from({ length: preDays }, (_, index) => { const date = new Date(preStart); date.setUTCDate(date.getUTCDate() + index); return dayKey(date); });
    const postDates = Array.from({ length: postDays }, (_, index) => { const date = new Date(postStart); date.setUTCDate(date.getUTCDate() + index); return dayKey(date); });
    const treatedPreSeries = preDates.map((date) => treatment.reduce((sum, region) => sum + (regionDaily.get(region + "::" + date) ?? 0), 0) / treatment.length);
    const treatedPreTrend = treatedPreSeries.length > 1 ? treatedPreSeries.reduce((sum, value, index) => sum + (index - (treatedPreSeries.length - 1) / 2) * value, 0) / treatedPreSeries.reduce((sum, _, index) => sum + (index - (treatedPreSeries.length - 1) / 2) ** 2, 0) : 0;
    const controlPreSeries = preDates.map((date) => control.reduce((sum, region) => sum + (regionDaily.get(region + "::" + date) ?? 0), 0) / control.length);
    const controlPreTrend = controlPreSeries.length > 1 ? controlPreSeries.reduce((sum, value, index) => sum + (index - (controlPreSeries.length - 1) / 2) * value, 0) / controlPreSeries.reduce((sum, _, index) => sum + (index - (controlPreSeries.length - 1) / 2) ** 2, 0) : 0;
    const preTrendGap = treatedPreTrend - controlPreTrend;
    // Scale the slope gap over the full pre-period against treatment baseline revenue.
    // This is a practical warning threshold, not a formal parallel-trends hypothesis test.
    const preTrendGapPercent = treatmentPre > 0 ? preTrendGap * Math.max(1, preDays - 1) / treatmentPre * 100 : null;
    const preTrendStatus = preTrendGapPercent === null
      ? "not_assessed"
      : Math.abs(preTrendGapPercent) > 10
        ? "warning"
        : "no_obvious_drift";
    const synthetic = fitSyntheticWeights(treatedPreSeries, control.map((region) => preDates.map((date) => regionDaily.get(region + "::" + date) ?? 0)));
    const syntheticPost = synthetic ? postDates.map((date) => control.reduce((sum, region, index) => sum + (regionDaily.get(region + "::" + date) ?? 0) * synthetic.weights[index], 0)) : [];
    const treatedPost = postDates.map((date) => treatment.reduce((sum, region) => sum + (regionDaily.get(region + "::" + date) ?? 0), 0) / treatment.length);
    const syntheticLift = synthetic && syntheticPost.length ? treatedPost.reduce((sum, value, index) => sum + value - syntheticPost[index], 0) / syntheticPost.length : null;
    const syntheticIncremental = syntheticLift === null ? null : syntheticLift * treatment.length * postDays;
    const rmspe = (actual: number[], predicted: number[]) => actual.length && actual.length === predicted.length ? Math.sqrt(actual.reduce((sum, value, index) => sum + (value - predicted[index]) ** 2, 0) / actual.length) : null;
    const observedPostRmspe = synthetic ? rmspe(treatedPost, syntheticPost) : null;
    const syntheticPostPreRatio = synthetic?.rmspe && synthetic.rmspe > 0 && observedPostRmspe !== null ? observedPostRmspe / synthetic.rmspe : null;
    let syntheticPlacebosTested = 0, syntheticPlaceboExtreme = 0;
    if (syntheticPostPreRatio !== null && control.length >= 2) {
      for (let placeboIndex = 0; placeboIndex < control.length; placeboIndex++) {
        const placeboRegion = control[placeboIndex];
        const placeboDonors = control.filter((_, index) => index !== placeboIndex);
        const placeboPre = preDates.map((date) => regionDaily.get(placeboRegion + "::" + date) ?? 0);
        const placeboPost = postDates.map((date) => regionDaily.get(placeboRegion + "::" + date) ?? 0);
        const placeboFit = fitSyntheticWeights(placeboPre, placeboDonors.map((region) => preDates.map((date) => regionDaily.get(region + "::" + date) ?? 0)));
        if (!placeboFit || placeboFit.rmspe <= 1e-9) continue;
        const placeboSyntheticPost = postDates.map((date) => placeboDonors.reduce((sum, region, index) => sum + (regionDaily.get(region + "::" + date) ?? 0) * placeboFit.weights[index], 0));
        const placeboPostRmspe = rmspe(placeboPost, placeboSyntheticPost);
        if (placeboPostRmspe === null) continue;
        syntheticPlacebosTested++;
        if (placeboPostRmspe / placeboFit.rmspe >= syntheticPostPreRatio) syntheticPlaceboExtreme++;
      }
    }
    const syntheticPlaceboPValue = syntheticPlacebosTested ? (syntheticPlaceboExtreme + 1) / (syntheticPlacebosTested + 1) : null;
    const preGapSeries = treatedPreSeries.map((value, index) => value - controlPreSeries[index]);
    const preGapMean = preGapSeries.reduce((sum, value) => sum + value, 0) / Math.max(1, preGapSeries.length);
    const preGapSd = preGapSeries.length > 1 ? Math.sqrt(preGapSeries.reduce((sum, value) => sum + (value - preGapMean) ** 2, 0) / (preGapSeries.length - 1)) : null;
    const minimumDetectableLift = preGapSd === null ? null : (1.96 + 0.84) * preGapSd * Math.sqrt(1 / Math.max(1, preDays) + 1 / Math.max(1, postDays));
    const minimumDetectableLiftPercent = minimumDetectableLift !== null && treatmentPre > 0 ? minimumDetectableLift / treatmentPre * 100 : null;
    const disjointGroups = treatment.every((region) => !control.includes(region));
    const valid = treatment.length >= 2 && control.length >= 2 && disjointGroups && postStart > preStart && postEnd >= postStart && postStart <= now && postEnd <= now && preStart >= since && !hasNext;
    geo = { available: valid, treatment, control, preDays, preStart: dayKey(preStart), postStart: dayKey(postStart), postEnd: dayKey(postEnd), treatmentPre, treatmentPost, controlPre, controlPost, liftPerRegionDay, liftPercent, incrementalRevenue: liftPerRegionDay * treatment.length * postDays, postDays, permutationPValue, assignmentsTested: assignments.length, syntheticLiftPerRegionDay: syntheticLift, syntheticIncrementalRevenue: syntheticIncremental, syntheticPreRmspe: synthetic?.rmspe ?? null, syntheticPlaceboPValue, syntheticPlacebosTested, syntheticPostPreRatio, minimumDetectableLift, minimumDetectableLiftPercent, preTrendGap, treatedPreTrend, controlPreTrend, preTrendGapPercent, preTrendStatus, syntheticWeights: synthetic?.weights ?? [], note: valid ? "Difference-in-differences estimate with an exact region-label permutation test where 12 or fewer regions are selected. This includes a pre-period synthetic control and an exhaustive region-label permutation diagnostic. The assignment was not randomized, so its p-value is not a randomized-trial causal p-value; confounding may remain. The pre-trend gap is a diagnostic, not a formal parallel-trends test." : "Use at least two distinct treatment and two control regions, dates within the 365-day data window, past test dates, and a complete Shopify order scan (not capped at 10,000 orders)." };
  }
  if (measurementImport) geo = null; // GeoLift experiment runs are recalculated from connected Shopify orders, never imported observational CSVs.
  return {
    currency, today, model, geo, savedExperiments: savedExperimentsWithRuns,
    scanned: measurementImport?.orderCount ?? scanned, capped: hasNext,
    measurementSource: measurementImport ? "historical_csv" : "live_shopify",
    measurementImport: measurementImport ? {
      startDate: dayKey(measurementImport.startDate), endDate: dayKey(measurementImport.endDate),
      orderCount: measurementImport.orderCount, warnings: (measurementImport.warnings as string[]) ?? [],
    } : null,
    params: { treatment: url.searchParams.get("treatment") ?? "", control: url.searchParams.get("control") ?? "", postStart: dayKey(postStart), postEnd: dayKey(postEnd), preDays } };
};

export default function MeasurementLab() {
  const d = useLoaderData<typeof loader>();
  const matchingExperiment = d.geo?.available ? d.savedExperiments.find((experiment: any) =>
    JSON.stringify(experiment.treatment) === JSON.stringify(d.geo!.treatment) &&
    JSON.stringify(experiment.control) === JSON.stringify(d.geo!.control) &&
    dayKey(experiment.postStart) === d.geo!.postStart && dayKey(experiment.postEnd) === d.geo!.postEnd && experiment.preDays === d.geo!.preDays
  ) : undefined;
  return <s-page heading="Marketing measurement lab">
    <s-section heading="Marketing mix modeling (MMM)">
      <s-banner tone="info" heading={d.measurementSource === "historical_csv" ? "Using imported historical data" : "Using connected Shopify data"}>{d.measurementSource === "historical_csv" ? `MMM is using ${d.measurementImport?.orderCount ?? 0} imported Shopify orders and daily Meta/Google spend (${d.measurementImport?.startDate} to ${d.measurementImport?.endDate}). Imported data is isolated from live profit reporting. GeoLift still uses connected Shopify orders and requires a real experiment.` : "You can upload historical Shopify, Meta and Google CSV exports to run MMM against a merchant's prior-year data."} <s-button href="/app/measurement-import" variant="secondary">Historical data import</s-button></s-banner>
      <s-paragraph>Bayesian ridge marketing-mix regression estimates how channel spend relates to daily Shopify order totals using connected-provider and manual spend, channel-specific adstock decay rates selected using expanding-window rolling validation, saturation, linear trend, weekday effects and smooth annual seasonal controls.  Training-period spend VIF helps flag multicollinearity across all model controls.  The outcome uses Shopify current order total, which may include shipping and taxes; it is not net product sales. For a given day/channel, connected-provider spend takes precedence and manual spend for that same key is skipped to avoid double counting.</s-paragraph>
      {!d.model.available ? <s-banner tone="warning">{d.model.note} {!d.capped && "Connect ad accounts or enter historical marketing spend to build a usable time series."}</s-banner> : <>
        {!d.model.decisionReady && <s-banner tone="warning"><s-stack gap="base"><s-text>Exploratory results only — do not use these channel rankings as automated budget recommendations.</s-text>{d.model.decisionReasons.map((reason: string) => <s-text key={reason}>{reason}</s-text>)}</s-stack></s-banner>}
        {d.model.decisionReady && <s-banner tone="success">Reliability checks passed for this dataset. Channel estimates are suitable for further review, but remain observational and are not causal ROAS.</s-banner>}
        <s-grid gridTemplateColumns="repeat(4, minmax(0, 1fr))" gap="base">
          <s-grid-item><s-section heading="Model fit (R²)"><s-heading>{(d.model.r2! * 100).toFixed(1)}%</s-heading><s-text>In-sample fit; posterior df {d.model.posteriorDf?.toFixed(0) ?? "—"}</s-text></s-section></s-grid-item>
          <s-grid-item><s-section heading="Shopify revenue"><s-heading>{money(d.model.actualRevenue, d.currency)}</s-heading><s-text>365-day observed outcome</s-text></s-section></s-grid-item>
          <s-grid-item><s-section heading="Channels modelled"><s-heading>{d.model.channels.length}</s-heading><s-text>Minimum activity threshold applied</s-text></s-section></s-grid-item><s-grid-item><s-section heading="Average selected adstock"><s-heading>{(d.model.adstockDecay * 100).toFixed(0)}%</s-heading><s-text>{d.model.adstockValidationFolds} rolling 14-day folds · WAPE: {d.model.adstockValidationWape === null ? "Unavailable" : d.model.adstockValidationWape.toFixed(1) + "%"}</s-text></s-section></s-grid-item>
          <s-grid-item><s-section heading="Holdout WAPE"><s-heading>{d.model.holdoutWape === null ? "—" : d.model.holdoutWape.toFixed(1) + "%"}</s-heading><s-text>{d.model.holdoutDays} later days withheld from fitting</s-text></s-section></s-grid-item>
        </s-grid>
        <s-table>
          <s-table-header-row><s-table-header>Channel</s-table-header><s-table-header>Spend</s-table-header><s-table-header>Modelled contribution</s-table-header><s-table-header>Approx. 95% modelled contribution credible interval</s-table-header><s-table-header>Modelled contribution / spend</s-table-header><s-table-header>Spend VIF</s-table-header><s-table-header>Adstock decay</s-table-header><s-table-header>Prior sensitivity range</s-table-header><s-table-header>Block bootstrap 95% range</s-table-header><s-table-header>Positive estimates</s-table-header><s-table-header>Training rank stability</s-table-header></s-table-header-row>
          <s-table-body>{d.model.channels.map((row) => <s-table-row key={row.channel}><s-table-cell>{row.channel}</s-table-cell><s-table-cell>{money(row.spend, d.currency)}</s-table-cell><s-table-cell>{money(row.contribution, d.currency)}</s-table-cell><s-table-cell>{money(row.lower, d.currency)} to {money(row.upper, d.currency)}</s-table-cell><s-table-cell>{row.roas === null ? "—" : row.roas.toFixed(2) + "x"}</s-table-cell><s-table-cell>{row.vif === null ? "—" : row.vif.toFixed(1)}</s-table-cell><s-table-cell>{(row.adstockDecay * 100).toFixed(0)}%</s-table-cell><s-table-cell>{row.priorSensitivityPercent === null ? "—" : row.priorSensitivityPercent.toFixed(0) + "%"}</s-table-cell><s-table-cell>{row.bootstrapLow === null || row.bootstrapHigh === null ? "—" : money(row.bootstrapLow, d.currency) + " to " + money(row.bootstrapHigh, d.currency) + " · " + row.bootstrapReplicates + " runs"}</s-table-cell><s-table-cell>{row.bootstrapPositiveShare === null ? "—" : row.bootstrapPositiveShare.toFixed(0) + "%"}</s-table-cell><s-table-cell>{row.stabilityRank === null ? "—" : "#" + row.stabilityRank + (row.stabilityRankRange === null ? "" : " · ±" + row.stabilityRankRange) + (row.stabilityRankMatch === null ? "" : " · " + row.stabilityRankMatch.toFixed(0) + "% same-rank")}</s-table-cell></s-table-row>)}</s-table-body>
        </s-table>
      </>}
      {d.model.bestBaselineWape !== null && <s-paragraph>Holdout benchmark — MMM WAPE: {d.model.holdoutWape?.toFixed(1) ?? "—"}%; weekly seasonal-naive: {d.model.weeklyNaiveWape?.toFixed(1) ?? "—"}%; training-mean: {d.model.trainingMeanWape?.toFixed(1) ?? "—"}%. {d.model.mmmBeatsBaseline ? "MMM outperformed" : "MMM did not outperform"} the best simple baseline{d.model.baselineImprovementPercent === null ? "" : " by " + d.model.baselineImprovementPercent.toFixed(1) + "%"}. This compares forecasts, not causal marketing impact.</s-paragraph>}
      {d.model.holdoutR2 !== null && <s-paragraph>Out-of-time holdout R²: {(d.model.holdoutR2 * 100).toFixed(1)}%. Holdout WAPE: {d.model.holdoutWape?.toFixed(1) ?? "—"}%. Approximate 95% posterior predictive interval coverage: {d.model.holdoutCoverage?.toFixed(1) ?? "—"}% (nominal target 95%); mean interval width: {d.model.holdoutIntervalWidth === null ? "—" : money(d.model.holdoutIntervalWidth, d.currency)} per day. Lag-1 residual correlation: {d.model.residualLagOne === null ? "—" : d.model.residualLagOne.toFixed(2)} · Lag-7 residual correlation: {d.model.residualLagSeven === null ? "—" : d.model.residualLagSeven.toFixed(2)} · Mean holdout bias: {d.model.residualBiasPercent === null ? "—" : d.model.residualBiasPercent.toFixed(1) + "%"}. Coverage is a diagnostic, not a guarantee of calibrated forecasts.</s-paragraph>}
      {d.model.diagnostics.length > 0 && <s-banner tone="warning"><s-stack gap="base">{d.model.diagnostics.map((warning: string) => <s-text key={warning}>{warning}</s-text>)}</s-stack></s-banner>}
      <s-banner tone="info">Posterior predictive intervals include observation noise and coefficient uncertainty, but the model assumes conditionally independent Gaussian errors. Residual autocorrelation, promotions, pricing, stock availability, holidays, correlated spend and omitted variables can undermine calibration. This remains observational, not causal.</s-banner>
    </s-section>
    <s-section heading="Saved experiments">
      <s-paragraph>Save a study plan so its region groups, dates and lifecycle remain available between visits. Saving a plan does not randomize regions or launch a live campaign.</s-paragraph>
      <Form method="post">
        <s-stack gap="base">
          <input type="hidden" name="intent" value="create-experiment" />
          <label>Experiment name <input name="name" required maxLength={100} placeholder="Spring regional promotion test" /></label>
          <label>Treatment regions <input name="treatment" required defaultValue={d.params.treatment} placeholder="US-CA, US-NY" /></label>
          <label>Control regions <input name="control" required defaultValue={d.params.control} placeholder="US-TX, US-FL" /></label>
          <label>Test start <input name="postStart" type="date" required defaultValue={d.params.postStart} /></label>
          <label>Test end <input name="postEnd" type="date" required defaultValue={d.params.postEnd} /></label>
          <label>Pre-test days <input name="preDays" type="number" min="14" max="90" defaultValue={d.params.preDays} /></label>
          <s-button variant="primary" type="submit">Save experiment plan</s-button>
        </s-stack>
      </Form>
      {d.savedExperiments.length === 0 ? <s-text>No saved experiments yet.</s-text> : <s-table>
        <s-table-header-row><s-table-header>Experiment</s-table-header><s-table-header>Status</s-table-header><s-table-header>Regions</s-table-header><s-table-header>Test window</s-table-header><s-table-header>Update status</s-table-header></s-table-header-row>
        <s-table-body>{d.savedExperiments.map((experiment: any) => <s-table-row key={experiment.id}>
          <s-table-cell>{experiment.name}</s-table-cell>
          <s-table-cell>{experiment.status}</s-table-cell>
          <s-table-cell>T: {(experiment.treatment as string[]).join(", ")} · C: {(experiment.control as string[]).join(", ")}</s-table-cell>
          <s-table-cell>{dayKey(experiment.postStart)} to {dayKey(experiment.postEnd)} · {experiment.preDays} pre-days<br /><a href={`/app/measurement?treatment=${encodeURIComponent((experiment.treatment as string[]).join(","))}&control=${encodeURIComponent((experiment.control as string[]).join(","))}&postStart=${dayKey(experiment.postStart)}&postEnd=${dayKey(experiment.postEnd)}&preDays=${experiment.preDays}`}>Run analysis</a><br />{experiment.runs.length} snapshots</s-table-cell>
          <s-table-cell><Form method="post"><input type="hidden" name="intent" value="update-status" /><input type="hidden" name="id" value={experiment.id} /><select name="status" defaultValue={experiment.status}><option value="planned">Planned</option><option value="running">Running</option><option value="completed">Completed</option><option value="archived">Archived</option></select><s-button type="submit">Update</s-button></Form></s-table-cell>
        </s-table-row>)}</s-table-body>
      </s-table>}
      {d.savedExperiments.some((experiment: any) => experiment.runs.length > 0) && <s-section heading="Saved result history">
        {d.savedExperiments.filter((experiment: any) => experiment.runs.length > 0).map((experiment) => <s-section key={experiment.id} heading={experiment.name}>
          <s-table><s-table-header-row><s-table-header>Captured</s-table-header><s-table-header>Estimated lift</s-table-header><s-table-header>Incremental revenue</s-table-header><s-table-header>Pre-trend</s-table-header></s-table-header-row>
            <s-table-body>{experiment.runs.map((run: any) => {
              const result = run.result as Record<string, unknown>;
              return <s-table-row key={run.id}>
                <s-table-cell>{run.createdAt.toISOString()}</s-table-cell>
                <s-table-cell>{typeof result.liftPercent === "number" ? result.liftPercent.toFixed(1) + "%" : "—"}</s-table-cell>
                <s-table-cell>{typeof result.incrementalRevenue === "number" ? money(result.incrementalRevenue, run.currency) : "—"}</s-table-cell>
                <s-table-cell>{String(result.preTrendStatus ?? "not assessed")}</s-table-cell>
              </s-table-row>;
            })}</s-table-body>
          </s-table>
        </s-section>)}
      </s-section>}
    </s-section>
    <s-section heading="Geo lift / incrementality study">
      <s-paragraph>Compare revenue changes in selected treatment regions against control regions using a difference-in-differences estimator. Enter Shopify shipping-region codes such as US-CA, US-NY or GB-LND. Use comparable regions with similar pre-test trends.</s-paragraph>
      <Form method="get">
        <s-stack gap="base">
          <label>Treatment regions (comma-separated) <input name="treatment" defaultValue={d.params.treatment} placeholder="US-CA, US-NY" /></label>
          <label>Control regions (comma-separated) <input name="control" defaultValue={d.params.control} placeholder="US-TX, US-FL" /></label>
          <label>Test start date <input name="postStart" type="date" defaultValue={d.params.postStart} required /></label>
          <label>Test end date <input name="postEnd" type="date" defaultValue={d.params.postEnd} required /></label>
          <label>Pre-test period (days) <input name="preDays" type="number" min="14" max="90" defaultValue={d.params.preDays} /></label>
          <s-button variant="primary" type="submit">Run geo lift analysis</s-button>
        </s-stack>
      </Form>
      {d.geo && <>
        {!d.geo.available ? <s-banner tone="warning">{d.geo.note}</s-banner> : <>
          <s-grid gridTemplateColumns="repeat(3, minmax(0, 1fr))" gap="base">
            <s-grid-item><s-section heading="Estimated lift"><s-heading>{d.geo.liftPercent === null ? "—" : d.geo.liftPercent.toFixed(1) + "%"}</s-heading><s-text>Difference-in-differences vs treatment pre-period</s-text></s-section></s-grid-item>
            <s-grid-item><s-section heading="Incremental revenue"><s-heading>{money(d.geo.incrementalRevenue, d.currency)}</s-heading><s-text>Estimated over treatment regions and test days</s-text></s-section></s-grid-item>
            <s-grid-item><s-section heading="Daily lift / region"><s-heading>{money(d.geo.liftPerRegionDay, d.currency)}</s-heading><s-text>Adjusted for control-region change</s-text></s-section></s-grid-item>
            <s-grid-item><s-section heading="Permutation p-value"><s-heading>{d.geo.permutationPValue === null ? "Unavailable" : d.geo.permutationPValue.toFixed(3)}</s-heading><s-text>{d.geo.assignmentsTested.toLocaleString()} exhaustive assignments; observational diagnostic</s-text></s-section></s-grid-item>
          </s-grid>
          <s-table><s-table-header-row><s-table-header>Group</s-table-header><s-table-header>Pre-period daily revenue / region</s-table-header><s-table-header>Test-period daily revenue / region</s-table-header></s-table-header-row>
            <s-table-body><s-table-row><s-table-cell>Treatment ({d.geo.treatment.join(", ")})</s-table-cell><s-table-cell>{money(d.geo.treatmentPre, d.currency)}</s-table-cell><s-table-cell>{money(d.geo.treatmentPost, d.currency)}</s-table-cell></s-table-row><s-table-row><s-table-cell>Control ({d.geo.control.join(", ")})</s-table-cell><s-table-cell>{money(d.geo.controlPre, d.currency)}</s-table-cell><s-table-cell>{money(d.geo.controlPost, d.currency)}</s-table-cell></s-table-row></s-table-body>
          </s-table>
        </>}
        {matchingExperiment && <Form method="post">
          <input type="hidden" name="intent" value="save-result-snapshot" />
          <input type="hidden" name="experimentId" value={matchingExperiment.id} />
          <s-button variant="primary" type="submit">Save server-recalculated result snapshot</s-button>
        </Form>}
        <s-paragraph>Synthetic-control lift per treatment region/day: {d.geo.syntheticLiftPerRegionDay === null ? "Unavailable" : money(d.geo.syntheticLiftPerRegionDay, d.currency)} · Incremental revenue: {d.geo.syntheticIncrementalRevenue === null ? "Unavailable" : money(d.geo.syntheticIncrementalRevenue, d.currency)} · Pre-period RMSPE: {d.geo.syntheticPreRmspe === null ? "Unavailable" : money(d.geo.syntheticPreRmspe, d.currency)}</s-paragraph>
        <s-paragraph>In-space placebo diagnostic: {d.geo.syntheticPlaceboPValue === null ? "Unavailable (need a valid donor-region placebo fit)" : "p ≈ " + d.geo.syntheticPlaceboPValue.toFixed(3) + " across " + d.geo.syntheticPlacebosTested + " donor placebos"} · Observed post/pre RMSPE ratio: {d.geo.syntheticPostPreRatio === null ? "Unavailable" : d.geo.syntheticPostPreRatio.toFixed(2) + "x"}</s-paragraph>
        <s-paragraph>Approximate 80%-power minimum detectable lift: {d.geo.minimumDetectableLift === null ? "Unavailable" : money(d.geo.minimumDetectableLift, d.currency) + " per region/day"}{d.geo.minimumDetectableLiftPercent === null ? "" : " (" + d.geo.minimumDetectableLiftPercent.toFixed(1) + "% of treatment pre-period revenue)"}. This rough calculation assumes independent daily observations and does not adjust for serial correlation.</s-paragraph>
        <s-paragraph>Pre-period trend difference (treatment minus control): {money(d.geo.preTrendGap, d.currency)} per day² · Scaled pre-trend gap: {d.geo.preTrendGapPercent === null ? "Unavailable" : d.geo.preTrendGapPercent.toFixed(1) + "%"} · Pre-trend screen: {d.geo.preTrendStatus === "warning" ? "Warning — groups may have diverging trends" : d.geo.preTrendStatus === "no_obvious_drift" ? "No obvious drift detected" : "Not assessed"}. Control weights: {d.geo.syntheticWeights.map((weight, index) => `${d.geo!.control[index]} ${(weight * 100).toFixed(1)}%`).join(" · ")}</s-paragraph>
        {d.geo.preTrendStatus === "warning" && <s-banner tone="warning">Treatment and control regions show materially different pre-period trends. Do not interpret the estimated lift as causal without redesigning the comparison or justifying a trend adjustment.</s-banner>}<s-banner tone="info">{d.geo.note} Synthetic-control placebo ranks are descriptive and can be unstable with few donor regions; the approximate power estimate is a planning aid, not a guarantee.</s-banner>
      </>}
      {d.capped && <s-banner tone="warning">The Shopify order scan reached 10,000 orders. Geo results are disabled because the input data is incomplete.</s-banner>}
    </s-section>
    <s-section><s-paragraph>Data coverage: {d.scanned.toLocaleString()} Shopify orders scanned. Geo studies use shipping country/province codes and exclude orders without a valid shipping region. MMM uses one store currency and provider/manual daily spend.</s-paragraph></s-section>
  </s-page>;
}
