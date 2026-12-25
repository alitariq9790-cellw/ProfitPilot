import { createCipheriv, createDecipheriv, randomBytes } from "node:crypto";
import prisma from "../db.server";
import { getTikTokPageCount, isValidDailyAdSpendRecord } from "./ad-platform-normalization.server";

function key() { const raw=process.env.ADS_TOKEN_ENCRYPTION_KEY; if(!raw || !/^[a-f0-9]{64}$/i.test(raw)) throw new Error("ADS_TOKEN_ENCRYPTION_KEY must be a 32-byte hex value."); return Buffer.from(raw,"hex"); }
export function encryptToken(value:string) { const iv=randomBytes(12); const cipher=createCipheriv("aes-256-gcm",key(),iv); const data=Buffer.concat([cipher.update(value,"utf8"),cipher.final()]); return [iv.toString("hex"),cipher.getAuthTag().toString("hex"),data.toString("hex")].join(":"); }
export function decryptToken(value:string) { const [iv,tag,data]=value.split(":"); const decipher=createDecipheriv("aes-256-gcm",key(),Buffer.from(iv,"hex")); decipher.setAuthTag(Buffer.from(tag,"hex")); return Buffer.concat([decipher.update(Buffer.from(data,"hex")),decipher.final()]).toString("utf8"); }
export type Provider="meta"|"google"|"tiktok";
export function providerConfig(provider:Provider) {
 const env=provider.toUpperCase(); const clientId=process.env[`${env}_CLIENT_ID`]; const clientSecret=process.env[`${env}_CLIENT_SECRET`];
 if(!clientId||!clientSecret) throw new Error(`${env}_CLIENT_ID and ${env}_CLIENT_SECRET are required.`);
 return {clientId,clientSecret};
}
export async function syncProvider(connection:any) {
 const token=decryptToken(connection.accessTokenEncrypted); const from=new Date(); from.setDate(from.getDate()-30); const since=from.toISOString().slice(0,10); const until=new Date().toISOString().slice(0,10);
 let records:any[]=[]; let creativeRecords:any[]=[];
 if(connection.provider==="meta") {
  const version=process.env.META_GRAPH_VERSION||"v27.0"; const account=connection.externalAccountId;
  if(!account) throw new Error("Select a Meta ad account before syncing.");
  let next=`https://graph.facebook.com/${version}/${account}/insights?level=campaign&time_increment=1&time_range=${encodeURIComponent(JSON.stringify({since,until}))}&fields=account_id,account_currency,campaign_id,campaign_name,date_start,spend,impressions,clicks&limit=500&access_token=${encodeURIComponent(token)}`;
  while(next){const r=await fetch(next); const j:any=await r.json(); if(!r.ok||j.error) throw new Error(j.error?.message||`Meta API ${r.status}`); records.push(...(j.data||[])); next=j.paging?.next||"";}
  records=records.map(x=>({...x,provider:"meta",accountId:x.account_id,campaignId:x.campaign_id,campaignName:x.campaign_name,date:x.date_start,amount:Number(x.spend),currency:x.account_currency||"USD"}));
  // Pull individual ads so merchants can identify winners/losers, not just campaign spend.
  let adNext=`https://graph.facebook.com/${version}/${account}/insights?level=ad&time_increment=1&time_range=${encodeURIComponent(JSON.stringify({since,until}))}&fields=account_id,account_currency,ad_id,ad_name,adset_id,adset_name,campaign_id,campaign_name,date_start,spend,impressions,clicks,inline_link_clicks,ctr,cpc,cpm,frequency,quality_ranking,engagement_rate_ranking,conversion_rate_ranking,actions,action_values,purchase_roas&action_attribution_windows=1d_click,7d_click,1d_view,7d_view&limit=500&access_token=${encodeURIComponent(token)}`;
  while(adNext){const ar=await fetch(adNext);const aj:any=await ar.json();if(!ar.ok||aj.error)throw new Error(aj.error?.message||`Meta ad insights API ${ar.status}`);for(const x of aj.data||[]){
    const action=(x.actions||[]).find((v:any)=>["purchase","omni_purchase","offsite_conversion.fb_pixel_purchase","onsite_web_purchase"].includes(v.action_type));
    const value=(x.action_values||[]).find((v:any)=>["purchase","omni_purchase","offsite_conversion.fb_pixel_purchase","onsite_web_purchase"].includes(v.action_type));
    const roas=(x.purchase_roas||[]).find((v:any)=>["purchase","omni_purchase","offsite_conversion.fb_pixel_purchase","onsite_web_purchase"].includes(v.action_type));
    const spend=Number(x.spend||0);const purchaseValue=Number(value?.value||0);const reportedRoas=Number(roas?.value);
    const insightDate = new Date(String(x.date_start) + "T12:00:00.000Z");
    const purchaseTypes = ["purchase", "omni_purchase", "offsite_conversion.fb_pixel_purchase", "onsite_web_purchase"];
    for (const window of ["1d_click", "7d_click", "1d_view", "7d_view"]) {
      const windowAction = (x.actions || []).find((v: any) => purchaseTypes.includes(v.action_type));
      const windowValue = (x.action_values || []).find((v: any) => purchaseTypes.includes(v.action_type));
      const windowPurchases = Number(windowAction?.[window] ?? (window === "1d_click" ? windowAction?.value : 0) ?? 0);
      const windowRevenue = Number(windowValue?.[window] ?? (window === "1d_click" ? windowValue?.value : 0) ?? 0);
      await prisma.metaAdAttributionDaily.upsert({
        where: { shop_externalAccountId_adId_spendDate_attributionWindow: { shop: connection.shop, externalAccountId: String(x.account_id || account), adId: String(x.ad_id), spendDate: insightDate, attributionWindow: window } },
        create: { shop: connection.shop, externalAccountId: String(x.account_id || account), adId: String(x.ad_id), campaignId: x.campaign_id ? String(x.campaign_id) : null, adSetId: x.adset_id ? String(x.adset_id) : null, spendDate: insightDate, attributionWindow: window, purchases: windowPurchases, purchaseValue: windowRevenue, currency: x.account_currency || "USD" },
        update: { campaignId: x.campaign_id ? String(x.campaign_id) : null, adSetId: x.adset_id ? String(x.adset_id) : null, purchases: windowPurchases, purchaseValue: windowRevenue, currency: x.account_currency || "USD", syncedAt: new Date() }
      });
    }
    await prisma.metaAdInsightDaily.upsert({where:{shop_externalAccountId_adId_spendDate:{shop:connection.shop,externalAccountId:String(x.account_id||account),adId:String(x.ad_id),spendDate:new Date(`${x.date_start}T12:00:00.000Z`)}},create:{shop:connection.shop,externalAccountId:String(x.account_id||account),adId:String(x.ad_id),adName:String(x.ad_name||x.ad_id),adSetId:x.adset_id?String(x.adset_id):null,adSetName:x.adset_name||null,campaignId:x.campaign_id?String(x.campaign_id):null,campaignName:x.campaign_name||null,spendDate:new Date(`${x.date_start}T12:00:00.000Z`),spend,impressions:Number(x.impressions||0),clicks:Number(x.clicks||0),linkClicks:Number(x.inline_link_clicks||0),ctr:x.ctr==null?null:Number(x.ctr),cpc:x.cpc==null?null:Number(x.cpc),cpm:x.cpm==null?null:Number(x.cpm),purchases:Number(action?.value||0),purchaseValue,currency:x.account_currency||"USD",frequency:x.frequency==null?null:Number(x.frequency),qualityRanking:x.quality_ranking||null,engagementRateRanking:x.engagement_rate_ranking||null,conversionRateRanking:x.conversion_rate_ranking||null,purchaseRoas:Number.isFinite(reportedRoas)?reportedRoas:(spend>0&&purchaseValue>0?purchaseValue/spend:null)},update:{adName:String(x.ad_name||x.ad_id),adSetId:x.adset_id?String(x.adset_id):null,adSetName:x.adset_name||null,campaignId:x.campaign_id?String(x.campaign_id):null,campaignName:x.campaign_name||null,spend,impressions:Number(x.impressions||0),clicks:Number(x.clicks||0),linkClicks:Number(x.inline_link_clicks||0),ctr:x.ctr==null?null:Number(x.ctr),cpc:x.cpc==null?null:Number(x.cpc),cpm:x.cpm==null?null:Number(x.cpm),purchases:Number(action?.value||0),purchaseValue,frequency:x.frequency==null?null:Number(x.frequency),qualityRanking:x.quality_ranking||null,engagementRateRanking:x.engagement_rate_ranking||null,conversionRateRanking:x.conversion_rate_ranking||null,purchaseRoas:Number.isFinite(reportedRoas)?reportedRoas:(spend>0&&purchaseValue>0?purchaseValue/spend:null),syncedAt:new Date()}});
  }adNext=aj.paging?.next||"";}
  const missingCreative = await prisma.metaAdInsightDaily.findMany({ where: { shop: connection.shop, externalAccountId: String(account), creativeThumbnailUrl: null }, select: { adId: true }, distinct: ["adId"], take: 40 });
  for (const item of missingCreative) {
    try {
      const creativeUrl = "https://graph.facebook.com/" + version + "/" + item.adId + "?" + new URLSearchParams({ fields: "id,creative{thumbnail_url,image_url,video_id,body,title}", access_token: token });
      const creativeResponse = await fetch(creativeUrl); const creativeBody = await creativeResponse.json();
      if (!creativeResponse.ok || creativeBody.error) continue;
      const creative = creativeBody.creative || {};
      await prisma.metaAdInsightDaily.updateMany({ where: { shop: connection.shop, externalAccountId: String(account), adId: item.adId }, data: { creativeThumbnailUrl: creative.thumbnail_url || null, creativeImageUrl: creative.image_url || null, creativeVideoId: creative.video_id ? String(creative.video_id) : null, creativeTitle: creative.title || null, creativeBody: creative.body || null } });
    } catch { /* Optional creative previews must not block core reporting. */ }
  }
 } else if(connection.provider==="google") {
  const cfg=providerConfig("google"); const refresh=connection.refreshTokenEncrypted?decryptToken(connection.refreshTokenEncrypted):null; if(!refresh) throw new Error("Google refresh token missing; reconnect the account.");
  const tr=await fetch("https://oauth2.googleapis.com/token",{method:"POST",headers:{"content-type":"application/x-www-form-urlencoded"},body:new URLSearchParams({client_id:cfg.clientId,client_secret:cfg.clientSecret,refresh_token:refresh,grant_type:"refresh_token"})}); const tj:any=await tr.json(); if(!tr.ok) throw new Error(tj.error_description||"Google token refresh failed");
  const developer=process.env.GOOGLE_ADS_DEVELOPER_TOKEN; if(!developer) throw new Error("GOOGLE_ADS_DEVELOPER_TOKEN is required for Google Ads reporting.");
  const customer=String(connection.externalAccountId||"").replace(/-/g,""); const query=`SELECT campaign.id,campaign.name,segments.date,metrics.cost_micros,metrics.impressions,metrics.clicks,customer.currency_code FROM campaign WHERE segments.date BETWEEN '${since}' AND '${until}' AND campaign.status != 'REMOVED'`;
  const r=await fetch(`https://googleads.googleapis.com/${process.env.GOOGLE_ADS_API_VERSION||"v23"}/customers/${customer}/googleAds:searchStream`,{method:"POST",headers:{authorization:`Bearer ${tj.access_token}`,"developer-token":developer,"content-type":"application/json"},body:JSON.stringify({query})}); const j:any=await r.json(); if(!r.ok) throw new Error(JSON.stringify(j.error||j));
  for(const batch of Array.isArray(j)?j:[]) for(const x of batch.results||[]) records.push({provider:"google",accountId:customer,campaignId:x.campaign.id,campaignName:x.campaign.name,date:x.segments.date,amount:Number(x.metrics.costMicros)/1e6,currency:String(x.customer?.currencyCode||x.customer?.currency_code||"").toUpperCase(),impressions:Number(x.metrics.impressions),clicks:Number(x.metrics.clicks)});
  await prisma.adPlatformConnection.update({where:{id:connection.id},data:{accessTokenEncrypted:encryptToken(tj.access_token),tokenExpiresAt:new Date(Date.now()+Number(tj.expires_in||3600)*1000)}});
 } else if(connection.provider==="tiktok") {
  const account=connection.externalAccountId; if(!account) throw new Error("Select a TikTok advertiser account before syncing.");
  const infoUrl = "https://business-api.tiktok.com/open_api/v1.3/advertiser/info/";
  const infoQuery = new URLSearchParams({ advertiser_ids: JSON.stringify([account]), fields: JSON.stringify(["advertiser_id", "currency"]) });
  const infoResponse = await fetch(\`\${infoUrl}?\${infoQuery}\`, { headers: { "Access-Token": token }, signal: AbortSignal.timeout(30000) });
  const infoBody: any = await infoResponse.json();
  if (!infoResponse.ok || infoBody.code !== 0) throw new Error(infoBody.message || \`TikTok advertiser info API \${infoResponse.status}\`);
  const accountCurrency = String(infoBody.data?.list?.[0]?.currency || "").toUpperCase();
  if (!/^[A-Z]{3}$/.test(accountCurrency)) throw new Error("TikTok did not return a valid advertiser currency; refusing to store spend in an assumed currency.");
  const url = "https://business-api.tiktok.com/open_api/v1.3/report/integrated/get/";
  const fetchTikTokRows = async (parameters: Record<string, string>) => {
    const rows: any[] = [];
    let page = 1, totalPages = 1;
    do {
      const query = new URLSearchParams({ advertiser_id: String(account), ...parameters, page: String(page), page_size: "1000" });
      const response = await fetch(\`\${url}?\${query}\`, { headers: { "Access-Token": token }, signal: AbortSignal.timeout(30000) });
      const body: any = await response.json();
      if (!response.ok || body.code !== 0) throw new Error(body.message || \`TikTok report API \${response.status}\`);
      const pageRows = Array.isArray(body.data?.list) ? body.data.list : [];
      rows.push(...pageRows);
      const total = Number(body.data?.page_info?.total_number);
      if (Number.isFinite(total)) totalPages = getTikTokPageCount(total, 1000, 100);
      else if (pageRows.length >= 1000) throw new Error("TikTok report omitted total-number pagination metadata; refusing to silently truncate results.");
      else totalPages = page;
      page++;
    } while (page <= totalPages);
    return rows;
  };
  const campaignRows = await fetchTikTokRows({
    service_type: "AUCTION", report_type: "BASIC", data_level: "AUCTION_CAMPAIGN",
    dimensions: JSON.stringify(["campaign_id", "stat_time_day"]),
    metrics: JSON.stringify(["campaign_name", "spend", "impressions", "clicks", "currency"]),
    start_date: since, end_date: until,
  });
  records = campaignRows.map((x: any) => ({
    provider: "tiktok", accountId: account, campaignId: x.dimensions?.campaign_id,
    campaignName: x.metrics?.campaign_name || x.dimensions?.campaign_id,
    date: String(x.dimensions?.stat_time_day).slice(0, 10), amount: Number(x.metrics?.spend || 0),
    currency: String(x.metrics?.currency || accountCurrency).toUpperCase(),
    impressions: Number(x.metrics?.impressions || 0), clicks: Number(x.metrics?.clicks || 0),
  }));
  try {
    const creativeRows = await fetchTikTokRows({
      service_type: "AUCTION", report_type: "BASIC", data_level: "AUCTION_AD",
      dimensions: JSON.stringify(["ad_id", "stat_time_day"]),
      metrics: JSON.stringify(["ad_name", "creative_id", "video_id", "spend", "impressions", "clicks", "conversion", "total_purchase_value", "currency"]),
      start_date: since, end_date: until,
    });
    creativeRecords = creativeRows.map((x: any) => ({
      adId: String(x.dimensions?.ad_id || ""), creativeId: x.metrics?.creative_id ? String(x.metrics.creative_id) : null,
      creativeName: String(x.metrics?.ad_name || x.dimensions?.ad_id || ""), videoId: x.metrics?.video_id ? String(x.metrics.video_id) : null,
      date: String(x.dimensions?.stat_time_day || "").slice(0, 10), spend: Number(x.metrics?.spend || 0),
      impressions: Number(x.metrics?.impressions || 0), clicks: Number(x.metrics?.clicks || 0),
      conversions: Number(x.metrics?.conversion || 0), attributedGmv: Number(x.metrics?.total_purchase_value || 0),
      currency: String(x.metrics?.currency || accountCurrency).toUpperCase(),
    }));
  } catch { /* Optional ad-level reporting may be unavailable for some advertiser permissions. Campaign spend remains usable. */ }
 }
 for(const x of records){if(!isValidDailyAdSpendRecord(x))continue; await prisma.adSpendDaily.upsert({where:{shop_provider_externalAccountId_campaignId_spendDate:{shop:connection.shop,provider:connection.provider,externalAccountId:String(x.accountId||connection.externalAccountId),campaignId:String(x.campaignId),spendDate:new Date(`${x.date}T12:00:00.000Z`)}},create:{shop:connection.shop,provider:connection.provider,externalAccountId:String(x.accountId||connection.externalAccountId),campaignId:String(x.campaignId),campaignName:String(x.campaignName||x.campaignId),spendDate:new Date(`${x.date}T12:00:00.000Z`),spend:x.amount,currency:x.currency||"USD",impressions:x.impressions??null,clicks:x.clicks??null},update:{campaignName:String(x.campaignName||x.campaignId),spend:x.amount,currency:x.currency||"USD",impressions:x.impressions??null,clicks:x.clicks??null,syncedAt:new Date()}}); }
 if(connection.provider==="tiktok") for(const x of creativeRecords){if(!x.adId||!isValidDailyAdSpendRecord({campaignId:x.adId,date:x.date,amount:x.spend,currency:x.currency})||![x.impressions,x.clicks,x.conversions,x.attributedGmv].every((value:any)=>Number.isFinite(value)&&value>=0))continue;await prisma.tikTokAdCreativeDaily.upsert({where:{shop_advertiserId_adId_spendDate:{shop:connection.shop,advertiserId:String(connection.externalAccountId),adId:x.adId,spendDate:new Date(`${x.date}T12:00:00.000Z`)}},create:{shop:connection.shop,advertiserId:String(connection.externalAccountId),adId:x.adId,creativeId:x.creativeId,creativeName:x.creativeName,videoId:x.videoId,spendDate:new Date(`${x.date}T12:00:00.000Z`),spend:x.spend,impressions:x.impressions,clicks:x.clicks,conversions:x.conversions,attributedGmv:x.attributedGmv,currency:x.currency||"USD"},update:{creativeId:x.creativeId,creativeName:x.creativeName,videoId:x.videoId,spend:x.spend,impressions:x.impressions,clicks:x.clicks,conversions:x.conversions,attributedGmv:x.attributedGmv,syncedAt:new Date()}});}
 await prisma.adPlatformConnection.update({where:{id:connection.id},data:{lastSyncedAt:new Date(),lastError:null,status:"connected"}}); return records.length;
}
