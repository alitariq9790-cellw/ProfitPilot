import type { ActionFunctionArgs, HeadersFunction, LoaderFunctionArgs } from "react-router";
import { Form, useActionData, useLoaderData } from "react-router";
import { authenticate } from "../shopify.server";
import { boundary } from "@shopify/shopify-app-react-router/server";
import prisma from "../db.server";

const clean = (value: FormDataEntryValue | null, max = 1000) => String(value ?? "").trim().slice(0, max);

export const loader = async ({ request }: LoaderFunctionArgs) => {
  const { session } = await authenticate.admin(request);
  const actions = await prisma.aiOperatorAction.findMany({
    where: { shop: session.shop },
    orderBy: { createdAt: "desc" },
    take: 100,
  });
  return { actions };
};

export const action = async ({ request }: ActionFunctionArgs) => {
  const { session } = await authenticate.admin(request);
  const form = await request.formData();
  const id = clean(form.get("id"), 80);
  const note = clean(form.get("outcomeNote"));
  const outcome = clean(form.get("outcome"), 30);
  if (!id || !note || !["positive", "negative", "mixed", "unknown"].includes(outcome)) {
    return { ok: false as const, message: "Choose an outcome and enter a short result note." };
  }
  const existing = await prisma.aiOperatorAction.findFirst({ where: { id, shop: session.shop } });
  if (!existing) return { ok: false as const, message: "Action not found for this Shopify store." };
  const previous = existing.result && typeof existing.result === "object" && !Array.isArray(existing.result)
    ? existing.result as Record<string, unknown>
    : {};
  await prisma.aiOperatorAction.update({
    where: { id: existing.id },
    data: { result: { ...previous, merchantOutcome: outcome, merchantOutcomeNote: note, merchantOutcomeRecordedAt: new Date().toISOString() } },
  });
  return { ok: true as const, message: "Outcome note saved to this action's decision history." };
};

export default function AiDecisionMemory() {
  const { actions } = useLoaderData<typeof loader>();
  const result = useActionData<typeof action>();
  return <s-page heading="AI Decision Memory">
    <s-section>
      <s-paragraph>Decision history for this Shopify store. Record what happened after a recommendation or approved action so the team can compare predictions with observed outcomes. Notes are merchant-reported and do not prove causation.</s-paragraph>
      <s-grid gridTemplateColumns="repeat(3,minmax(0,1fr))" gap="base">
        <s-grid-item><s-box border="base" borderRadius="base" padding="base"><s-text color="subdued">Actions in history</s-text><s-heading>{actions.length}</s-heading></s-box></s-grid-item>
        <s-grid-item><s-box border="base" borderRadius="base" padding="base"><s-text color="subdued">Pending approval</s-text><s-heading>{actions.filter((a:any)=>a.status==="pending_approval").length}</s-heading></s-box></s-grid-item>
        <s-grid-item><s-box border="base" borderRadius="base" padding="base"><s-text color="subdued">With outcome notes</s-text><s-heading>{actions.filter((a:any)=>Boolean((a.result as any)?.merchantOutcomeNote)).length}</s-heading></s-box></s-grid-item>
      </s-grid>
      {result && <s-banner tone={result.ok ? "success" : "critical"}>{result.message}</s-banner>}
    </s-section>
    <s-section heading="Action history">
      {actions.length === 0 ? <s-banner tone="info">No AI operator actions have been created yet. Recommendations and approved actions will appear here as the store uses ProfitPilot.</s-banner> : actions.map((item:any) => {
        const stored = item.result && typeof item.result === "object" ? item.result as any : {};
        return <s-box key={item.id} border="base" borderRadius="base" padding="base">
          <s-stack direction="block" gap="small">
            <s-stack direction="inline" gap="small" alignItems="center"><s-heading>{item.title}</s-heading><s-badge tone={item.status==="pending_approval"?"warning":"info"}>{item.status}</s-badge></s-stack>
            <s-text color="subdued">{item.actionType} · {new Date(item.createdAt).toLocaleString()}</s-text>
            <s-paragraph>{item.explanation}</s-paragraph>
            {stored.merchantOutcomeNote ? <s-banner tone="info">Merchant-reported outcome: {stored.merchantOutcome} · {stored.merchantOutcomeNote}</s-banner> : <s-text color="subdued">No outcome recorded yet.</s-text>}
            <Form method="post">
              <input type="hidden" name="id" value={item.id}/>
              <s-stack direction="block" gap="small">
                <s-select label="Observed outcome" name="outcome" value="unknown">
                  <s-option value="positive">Positive</s-option><s-option value="negative">Negative</s-option><s-option value="mixed">Mixed</s-option><s-option value="unknown">Not sure yet</s-option>
                </s-select>
                <s-text-field label="What happened?" name="outcomeNote" placeholder="Record the observed result, timeframe and any context."/>
                <s-button variant="primary" type="submit">Save outcome note</s-button>
              </s-stack>
            </Form>
          </s-stack>
        </s-box>;
      })}
    </s-section>
    <s-section slot="aside" heading="Memory safeguards">
      <s-paragraph>Outcome notes are scoped to the authenticated Shopify store. They are editable by adding a new note on the same action, do not trigger automations, and should distinguish observed facts from assumptions.</s-paragraph>
      <s-button href="/app/autopilot">Open AI operator</s-button>
    </s-section>
  </s-page>;
}
export const headers: HeadersFunction = (args) => boundary.headers(args);
