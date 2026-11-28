import {normalizeName, normalizePhone, fingerprint} from './dealer-research.mjs';

export const ctSource = {
  id:'ct-dmv',kind:'official_registry',policyURL:'https://data.ct.gov/api/views/apne-w8c6',
  permissionBasis:'Connecticut DMV official public dataset. Metadata licenseId PUBLIC_DOMAIN. Business licensing evidence only.',
  reviewedAt:'2026-11-17T12:30:00Z',allowedOrigins:['https://data.ct.gov'],enabled:true
};
export function ctDealer(row, observedAt) {
  if (!['USED DEALER','NEW DEALER'].includes(row.license_type)) return null;
  return {name:row.business_name,sourceRecord:row.license_num+'|'+normalizeName(row.business_address+' '+row.city),
    address:row.business_address,city:row.city,region:row.state,country:'US',
    url:'https://data.ct.gov/d/apne-w8c6',observedAt,confidence:'official_registry',
    license:{id:row.license_num,type:row.license_type,expires:row.license_expiration,dba:row.dba_indicator || null},contacts:[]};
}
export function ctPageURL({city,offset=0,limit=100}) {
  if (!/^[a-z .'-]+$/i.test(city) || !Number.isSafeInteger(offset) || offset<0 || limit<1 || limit>500) throw new Error('Invalid registry query');
  const url=new URL('https://data.ct.gov/resource/apne-w8c6.json');
  url.search=new URLSearchParams({$where:"city='"+city.toUpperCase().replaceAll("'","''")+"'",
    $order:'license_num,business_address,business_name,dba_indicator',$offset:String(offset),$limit:String(limit)});
  return url.href;
}
// The saved actor supports custom terminology only when businessType is Custom.
export function discoveryMatrix({territories,keywords,maxResults=50,enrichEmails=false}) {
  if (!Array.isArray(territories) || !territories.length || !Array.isArray(keywords) || !keywords.length ||
      !Number.isInteger(maxResults) || maxResults<1 || maxResults>500) throw new Error('Invalid discovery matrix');
  const result=new Map();
  for (const territory of territories) for (const keyword of keywords) {
    if (!territory.name || !territory.region || !['city','county'].includes(territory.kind) || !keyword.trim()) throw new Error('Incomplete territory');
    const location=territory.name+', '+territory.region;
    const input={businessType:'Custom',location,searchQuery:keyword.trim()+' in '+location,maxResults,
      enrichEmails,verifyEmails:false,enrichSocials:false};
    const key=fingerprint([normalizeName(location),normalizeName(keyword),maxResults,enrichEmails]);
    result.set(key,{key,territory,actor:'samstorm/auto-dealer-lead-scraper',input});
  }
  return [...result.values()];
}
export function apifyPageURL(datasetId,offset=0,limit=100) {
  if (!/^[A-Za-z0-9]+$/.test(datasetId) || !Number.isSafeInteger(offset) || offset<0 || limit<1 || limit>1000) throw new Error('Invalid dataset page');
  // Do not use clean/dropEmpty because those change raw pagination counts.
  return `https://api.apify.com/v2/datasets/${datasetId}/items?format=json&offset=${offset}&limit=${limit}`;
}
// Normalize a reviewed export using an explicit field mapping. Unknown actor schemas
// require a mapping instead of silently inventing column names or dropping records.
export function mappedDealer(row,mapping,{observedAt,sourceURL}) {
  const value=key=>mapping[key] ? row[mapping[key]] : undefined;
  const name=value('name');
  if (!name) throw new Error('Dataset name field is missing');
  const contacts=[];
  const emails=value('email');
  for (const email of (Array.isArray(emails) ? emails : [emails]).filter(Boolean))
    contacts.push({kind:'email',value:email,ownershipSupported:false});
  const phone=normalizePhone(value('phone'));
  if (phone) contacts.push({kind:'phone',value:phone,ownershipSupported:false});
  return {name,website:value('website'),phone,address:value('address'),city:value('city'),region:value('region'),
    country:value('country'),sourceRecord:String(value('id') || fingerprint(row)),url:value('sourceURL') || sourceURL,
    observedAt,confidence:'source_reported',contacts,raw:row};
}
function decode(value) {
  return value.replace(/&amp;/gi,'&').replace(/&quot;/gi,'"').replace(/&#39;|&apos;/gi,"'")
    .replace(/&#(\d+);/g,(_,n)=>Number(n)<=0x10ffff ? String.fromCodePoint(Number(n)) : '');
}
export function pageContacts(html,url) {
  const safe=html.replace(/<(script|style)\b[^>]*>[\s\S]*?<\/\1>/gi,'');
  const text=decode(safe.replace(/<[^>]+>/g,' '));
  const links=[...safe.matchAll(/<a\b[^>]*href\s*=\s*["']([^"']+)["'][^>]*>([\s\S]*?)<\/a>/gi)]
    .map(match=>({href:decode(match[1]),label:decode(match[2].replace(/<[^>]+>/g,' ')).trim()}));
  const contacts=new Map(),pages=new Set();
  const domain = new URL(url).hostname.replace(/^www\./, '');
  const contactPage = /contact|about|team|staff/.test(new URL(url).pathname);
  function addEmail(value, context) {
    const email = value.trim().toLowerCase();
    if (!/^[^\s@,]+@[^\s@,]+\.[^\s@,]+$/.test(email)) return;
    const vendor = /website by|web design|powered by|site by|copyright agent|privacy officer/i.test(context);
    const publishedForBusiness = email.split('@')[1] === domain || contactPage ||
      /contact|email us|sales|enquiries|inquiries|reach us/i.test(context);
    contacts.set('email:' + email, {kind:'email', value:email,
      ownershipSupported:publishedForBusiness && !vendor, publicationContext:context.slice(0,300)});
  }
  for (const match of text.matchAll(/[A-Z0-9._%+-]+@[A-Z0-9.-]+\.[A-Z]{2,}/gi)) {
    addEmail(match[0], text.slice(Math.max(0, match.index-80), match.index+match[0].length+80));
  }
  for (const link of links) {
    if (/^mailto:/i.test(link.href)) {
      let email;
      try { email = decodeURIComponent(link.href.slice(7).split('?')[0]); }
      catch { continue; }
      addEmail(email, link.label);
    } else if (/^tel:/i.test(link.href)) {
      const phone=normalizePhone(link.href.slice(4));
      if (phone.length>=10) contacts.set('phone:'+phone,{kind:'phone',value:phone,ownershipSupported:true});
    } else {
      let target;try {target=new URL(link.href,url);} catch {continue;}
      if (target.protocol!=='https:' || target.username || target.password) continue;
      target.hash='';
      if (target.origin===new URL(url).origin && /contact|about|team|staff/i.test(target.pathname+' '+link.label)) pages.add(target.href);
      if (/^(www\.)?(facebook\.com|instagram\.com|linkedin\.com)$/.test(target.hostname))
        contacts.set('profile:'+target.href,{kind:'profile',value:target.href,ownershipSupported:true});
    }
  }
  if (/<form\b/i.test(safe) && /contact|message|enquir|inquir/i.test(text)) {
    contacts.set('form:' + url, {kind:'form',value:url,ownershipSupported:true});
  }
  return {contacts:[...contacts.values()],pages:[...pages],text};
}
export function inventoryEvidence(html,url,observedAt) {
  // Only explicit structured vehicle listings establish automatic inventory evidence.
  // Page count, search ranking and registry licenses do not establish current inventory.
  const sample=[];
  function visit(value) {
    if (!value || typeof value!=='object') return;
    if (Array.isArray(value)) {value.forEach(visit);return;}
    const types=[value['@type']].flat();
    const offers=[value.offers].flat().filter(Boolean);
    const available=offers.some(o=>/\/(InStock|LimitedAvailability)$/.test(o.availability || ''));
    if (types.some(t=>['Car','Vehicle','MotorVehicle'].includes(t)) && available && value.name && value.url) {
      try {
        const listing=new URL(value.url,url);
        if (listing.origin===new URL(url).origin && sample.length<5)
          sample.push({name:String(value.name).slice(0,200),url:listing.href,observedAt,availability:'published_in_stock'});
      } catch { /* Malformed structured item remains unverified. */ }
    }
    for (const child of Object.values(value)) if (child && typeof child==='object') visit(child);
  }
  for (const match of html.matchAll(/<script\b[^>]*type=["']application\/ld\+json["'][^>]*>([\s\S]*?)<\/script>/gi)) {
    try {visit(JSON.parse(match[1]));} catch { /* Invalid structured data is not inventory evidence. */ }
  }
  const unique=[...new Map(sample.map(row=>[row.url,row])).values()];
  return {activeInventory:unique.length ? true : null,sample:unique,observedInventoryMinimum:unique.length || null,
    totalInventory:null,independent:null,photoReview:null};
}
