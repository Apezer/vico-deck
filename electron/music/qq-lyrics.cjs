// 参考 Light Studio 的文本歌词匹配。只在开启联网且未命中本地 LRC 时查询，不请求音频。
// 此接口不是稳定的官方 SDK，超时或无结果时由上层回退到歌曲信息。
const origin='https://c.y.qq.com'
async function json(endpoint,params,signal){
 const url=new URL(endpoint,origin)
 url.search=new URLSearchParams({...params,format:'json',inCharset:'utf8',outCharset:'utf-8'})
 const res=await fetch(url,{signal:AbortSignal.any([signal,AbortSignal.timeout(6500)]),headers:{Referer:'https://y.qq.com/'},redirect:'error'})
 if(!res.ok)throw Error('HTTP '+res.status)
 const chunks=[]
 let bytes=0
 for await(const b of res.body){
  bytes+=b.length
  if(bytes>2097152)throw Error('response size')
  chunks.push(b)
 }
 return JSON.parse(Buffer.concat(chunks).toString('utf8'))
}
const normalize=s=>String(s||'').normalize('NFKC').toLowerCase().replace(/[^\p{L}\p{N}]/gu,'')
const core=s=>normalize(String(s).replace(/[(（【\[].*?[)）】\]]/g,''))
function match(s,list){
 const title=normalize(s.title),artist=normalize(s.artist)
 const artists=String(s.artist||'').split(/[,、&/;，]/).map(normalize).filter(Boolean)
 let best=null,top=0
 for(const entry of list){
  const name=entry.name||entry.songname,mid=entry.mid||entry.songmid
  if(!name||!/^[a-zA-Z0-9]+$/.test(mid||''))continue
  const performers=(entry.singer||[]).map(x=>normalize(x.name)).filter(Boolean)
  const same=normalize(name)===title
  if(!same&&(!core(name)||core(name)!==core(s.title)))continue
  const singer=performers.join('')===artist?1:performers.some(p=>artists.includes(p))?.85:0
  if(artist&&!singer)continue
  const time=Number(entry.interval||entry.duration)
  const diff=s.duration&&time?Math.abs(s.duration-time):null
  if(diff!=null&&diff>10||!same&&(diff==null||diff>4)||!artist&&(diff==null||diff>2))continue
  const score=.45*(same?1:.8)+.35*singer+.2*(diff==null?.4:1-diff/10)
  if(score>top){best=mid;top=score}
 }
 return best
}
async function resolve(s,signal){
 if(!s.title||!normalize(s.title))return ''
 const terms=[s.title+' '+(s.artist||''),s.title].map(t=>t.trim().slice(0,180))
 for(const w of new Set(terms)){
  const results=await json('/soso/fcgi-bin/client_search_cp',{w,p:1,n:10,cr:1},signal)
  if(results.code)throw Error('search')
  const mid=match(s,results.data?.song?.list||results.data?.songlist||[])
  if(!mid)continue
  const result=await json('/lyric/fcgi-bin/fcg_query_lyric_new.fcg',{songmid:mid,g_tk:5381},signal)
  if(result.retcode||!result.lyric)return ''
  const text=Buffer.from(result.lyric,'base64').toString('utf8').replace(/&#(x[\da-f]+|\d+);/gi,(_,code)=>{
   const n=code[0].toLowerCase()==='x'?parseInt(code.slice(1),16):Number(code)
   return n<=0x10ffff?String.fromCodePoint(n):''
  }).replace(/&(amp|apos|quot|lt|gt|nbsp);/g,(_,k)=>({amp:'&',apos:"'",quot:'"',lt:'<',gt:'>',nbsp:' '})[k])
  return /\[\d+:\d+(?:[.:]\d+)?\]\s*\S/.test(text)?text:''
 }
 return ''
}
module.exports={resolve,match}
