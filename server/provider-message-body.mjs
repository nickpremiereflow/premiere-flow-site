// Convert provider HTML into inert text. The view always HTML-escapes this result.
export function providerBody(body){
 if(typeof body?.text==='string'&&body.text.trim())return body.text;
 if(typeof body?.html!=='string')return '';
 const entities={amp:'&',lt:'<',gt:'>',quot:'"',apos:"'",nbsp:' '};
 return body.html.replace(/<(script|style|head)\b[^>]*>[\s\S]*?<\/\1\s*>/gi,'')
  .replace(/<br\s*\/?\s*>/gi,'\n').replace(/<\/(?:p|div|li|tr|h[1-6])\s*>/gi,'\n')
  .replace(/<[^>]*>/g,'').replace(/&(#x[\da-f]+|#\d+|amp|lt|gt|quot|apos|nbsp);/gi,(m,key)=>{
   if(key[0]!=='#')return entities[key.toLowerCase()]||m;
   const n=key[1].toLowerCase()==='x'?parseInt(key.slice(2),16):Number(key.slice(1));
   return n>0&&n<=0x10ffff?String.fromCodePoint(n):'';
  }).replace(/\r/g,'').replace(/[ \t]+\n/g,'\n').replace(/\n{3,}/g,'\n\n').trim();
}
