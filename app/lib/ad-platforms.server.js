import prisma from "../db.server.js";
import { encryptAes256Gcm, decryptAes256Gcm } from "./server/node-token-crypto.js";

export function encryptToken(value) {
  return encryptAes256Gcm(value, process.env.ADS_TOKEN_ENCRYPTION_KEY, { variableName: "ADS_TOKEN_ENCRYPTION_KEY" });
}
export function decryptToken(value) {
  return decryptAes256Gcm(value, process.env.ADS_TOKEN_ENCRYPTION_KEY, { variableName: "ADS_TOKEN_ENCRYPTION_KEY" });
}
export function providerConfig(provider) {
 const env=provider.toUpperCase(); const clientId=process.env[`${env}_CLIENT_ID`]; const clientSecret=process.env[`${env}_CLIENT_SECRET`];
 if(!clientId||!clientSecret) throw new Error(`${env}_CLIENT_ID and ${env}_CLIENT_SECRET are required.`);
 return {clientId,clientSecret};
}
export async function syncProvider(connection) {
 const token=decryptToken(connection.accessTokenEncrypted); const from=new Date(); from.setDate(from.getDate()-30); const since=from.toISOString().slice(0,10); const until=new Date().toISOString().slice(0,10);
 let records=[];
 if(connection.provider==="meta") {
  const version=process.env.META_GRAPH_VERSION||"v27.0"; const account=connection.externalAccountId;
  if(!account) throw new Error("Select a Meta ad account before syncing.");
  let next=`https://graph.facebook.com/${version}/${account}/insights?level=campaign&time_increment=1&time_range=${encodeURIComponent(JSON.stringify({since,until}))}&fields=account_id,account_currency,campaign_id,campaign_name,date_start,spend,impressions,clicks&limit=500&access_token=${encodeURIComponent(token)}`;
  while(next){const r=await fetch(next); const j=await r.json(); if(!r.ok||j.error) throw new Error(j.error?.message||`Meta API ${r.status}`); records.push(...(j.data||[])); next=j.paging?.next||"";}
  records=records.map(x=>({...x,provider:"meta",accountId:x.account_id,campaignId:x.campaign_id,campaignName:x.campaign_name,date:x.date_start,amount:Number(x.spend),currency:x.account_currency||connection.currency||"USD"}));
  // Pull individual ads so merchants can identify winners/losers, not just campaign spend.
  let adNext=`https://graph.facebook.com/${version}/${account}/insights?level=ad&time_increment=1&time_range=${encodeURIComponent(JSON.stringify({since,until}))}&fields=account_id,ad_id,ad_name,adset_id,adset_name,campaign_id,campaign_name,date_start,spend,impressions,clicks,inline_link_clicks,ctr,cpc,cpm,frequency,quality_ranking,engagement_rate_ranking,conversion_rate_ranking,actions,action_values,purchase_roas&action_attribution_windows=1d_click,7d_click,1d_view,7d_view&limit=500&access_token=${encodeURIComponent(token)}`;
  while(adNext){const ar=await fetch(adNext);const aj=await ar.json();if(!ar.ok||aj.error)throw new Error(aj.error?.message||`Meta ad insights API ${ar.status}`);for(const x of aj.data||[]){
    const action=(x.actions||[]).find((v)=>["purchase","omni_purchase","offsite_conversion.fb_pixel_purchase","onsite_web_purchase"].includes(v.action_type));
    const value=(x.action_values||[]).find((v)=>["purchase","omni_purchase","offsite_conversion.fb_pixel_purchase","onsite_web_purchase"].includes(v.action_type));
    const roas=(x.purchase_roas||[]).find((v)=>["purchase","omni_purchase","offsite_conversion.fb_pixel_purchase","onsite_web_purchase"].includes(v.action_type));
    const spend=Number(x.spend||0);const purchaseValue=Number(value?.value||0);const reportedRoas=Number(roas?.value);
    const insightDate = new Date(String(x.date_start) + "T12:00:00.000Z");
    const purchaseTypes = ["purchase", "omni_purchase", "offsite_conversion.fb_pixel_purchase", "onsite_web_purchase"];
    for (const window of ["1d_click", "7d_click", "1d_view", "7d_view"]) {
      const windowAction = (x.actions || []).find((v) => purchaseTypes.includes(v.action_type));
      const windowValue = (x.action_values || []).find((v) => purchaseTypes.includes(v.action_type));
      const windowPurchases = Number(windowAction?.[window] ?? (window === "1d_click" ? windowAction?.value : 0) ?? 0);
      const windowRevenue = Number(windowValue?.[window] ?? (window === "1d_click" ? windowValue?.value : 0) ?? 0);
      await prisma.metaAdAttributionDaily.upsert({
        where: { shop_externalAccountId_adId_spendDate_attributionWindow: { shop: connection.shop, externalAccountId: String(x.account_id || account), adId: String(x.ad_id), spendDate: insightDate, attributionWindow: window } },
        create: { shop: connection.shop, externalAccountId: String(x.account_id || account), adId: String(x.ad_id), campaignId: x.campaign_id ? String(x.campaign_id) : null, adSetId: x.adset_id ? String(x.adset_id) : null, spendDate: insightDate, attributionWindow: window, purchases: windowPurchases, purchaseValue: windowRevenue, currency: x.account_currency || "USD" },
        update: { campaignId: x.campaign_id ? String(x.campaign_id) : null, adSetId: x.adset_id ? String(x.adset_id) : null, purchases: windowPurchases, purchaseValue: windowRevenue, currency: x.account_currency || "USD", syncedAt: new Date() }
      });
    }
    await prisma.metaAdInsightDaily.upsert({where:{shop_externalAccountId_adId_spendDate:{shop:connection.shop,externalAccountId:String(x.account_id||account),adId:String(x.ad_id),spendDate:new Date(`${x.date_start}T12:00:00.000Z`)}},create:{shop:connection.shop,externalAccountId:String(x.account_id||account),adId:String(x.ad_id),adName:String(x.ad_name||x.ad_id),adSetId:x.adset_id?String(x.adset_id):null,adSetName:x.adset_name||null,campaignId:x.campaign_id?String(x.campaign_id):null,campaignName:x.campaign_name||null,spendDate:new Date(`${x.date_start}T12:00:00.000Z`),spend,impressions:Number(x.impressions||0),clicks:Number(x.clicks||0),linkClicks:Number(x.inline_link_clicks||0),ctr:x.ctr==null?null:Number(x.ctr),cpc:x.cpc==null?null:Number(x.cpc),cpm:x.cpm==null?null:Number(x.cpm),purchases:Number(action?.value||0),purchaseValue,currency:x.account_currency||connection.currency||"USD",frequency:x.frequency==null?null:Number(x.frequency),qualityRanking:x.quality_ranking||null,engagementRateRanking:x.engagement_rate_ranking||null,conversionRateRanking:x.conversion_rate_ranking||null,purchaseRoas:Number.isFinite(reportedRoas)?reportedRoas:(spend>0&&purchaseValue>0?purchaseValue/spend:null)},update:{adName:String(x.ad_name||x.ad_id),adSetId:x.adset_id?String(x.adset_id):null,adSetName:x.adset_name||null,campaignId:x.campaign_id?String(x.campaign_id):null,campaignName:x.campaign_name||null,spend,impressions:Number(x.impressions||0),clicks:Number(x.clicks||0),linkClicks:Number(x.inline_link_clicks||0),ctr:x.ctr==null?null:Number(x.ctr),cpc:x.cpc==null?null:Number(x.cpc),cpm:x.cpm==null?null:Number(x.cpm),purchases:Number(action?.value||0),purchaseValue,frequency:x.frequency==null?null:Number(x.frequency),qualityRanking:x.quality_ranking||null,engagementRateRanking:x.engagement_rate_ranking||null,conversionRateRanking:x.conversion_rate_ranking||null,purchaseRoas:Number.isFinite(reportedRoas)?reportedRoas:(spend>0&&purchaseValue>0?purchaseValue/spend:null),syncedAt:new Date()}});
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
  const tr=await fetch("https://oauth2.googleapis.com/token",{method:"POST",headers:{"content-type":"application/x-www-form-urlencoded"},body:new URLSearchParams({client_id:cfg.clientId,client_secret:cfg.clientSecret,refresh_token:refresh,grant_type:"refresh_token"})}); const tj=await tr.json(); if(!tr.ok) throw new Error(tj.error_description||"Google token refresh failed");
  const developer=process.env.GOOGLE_ADS_DEVELOPER_TOKEN; if(!developer) throw new Error("GOOGLE_ADS_DEVELOPER_TOKEN is required for Google Ads reporting.");
  const customer=String(connection.externalAccountId||"").replace(/-/g,""); const query=`SELECT campaign.id,campaign.name,segments.date,metrics.cost_micros,metrics.impressions,metrics.clicks FROM campaign WHERE segments.date BETWEEN '${since}' AND '${until}' AND campaign.status != 'REMOVED'`;
  const r=await fetch(`https://googleads.googleapis.com/${process.env.GOOGLE_ADS_API_VERSION||"v23"}/customers/${customer}/googleAds:searchStream`,{method:"POST",headers:{authorization:`Bearer ${tj.access_token}`,"developer-token":developer,"content-type":"application/json"},body:JSON.stringify({query})}); const j=await r.json(); if(!r.ok) throw new Error(JSON.stringify(j.error||j));
  for(const batch of Array.isArray(j)?j:[]) for(const x of batch.results||[]) records.push({provider:"google",accountId:customer,campaignId:x.campaign.id,campaignName:x.campaign.name,date:x.segments.date,amount:Number(x.metrics.costMicros)/1e6,currency:connection.currency||"USD",impressions:Number(x.metrics.impressions),clicks:Number(x.metrics.clicks)});
  await prisma.adPlatformConnection.update({where:{id:connection.id},data:{accessTokenEncrypted:encryptToken(tj.access_token),tokenExpiresAt:new Date(Date.now()+Number(tj.expires_in||3600)*1000)}});

 }
 for(const x of records){if(!x.campaignId||!x.date||!Number.isFinite(x.amount))continue; await prisma.adSpendDaily.upsert({where:{shop_provider_externalAccountId_campaignId_spendDate:{shop:connection.shop,provider:connection.provider,externalAccountId:String(x.accountId||connection.externalAccountId),campaignId:String(x.campaignId),spendDate:new Date(`${x.date}T12:00:00.000Z`)}},create:{shop:connection.shop,provider:connection.provider,externalAccountId:String(x.accountId||connection.externalAccountId),campaignId:String(x.campaignId),campaignName:String(x.campaignName||x.campaignId),spendDate:new Date(`${x.date}T12:00:00.000Z`),spend:x.amount,currency:x.currency||"USD",impressions:x.impressions??null,clicks:x.clicks??null},update:{campaignName:String(x.campaignName||x.campaignId),spend:x.amount,currency:x.currency||"USD",impressions:x.impressions??null,clicks:x.clicks??null,syncedAt:new Date()}}); }

 await prisma.adPlatformConnection.update({where:{id:connection.id},data:{lastSyncedAt:new Date(),lastError:null,status:"connected"}}); return records.length;
}
