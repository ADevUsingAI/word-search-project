/**
 * Word Finder CSV Sync — Cloudflare Worker
 * Required secrets: GITHUB_TOKEN (repo Contents read/write), ADMIN_KEY (long random secret).
 */
const OWNER = 'ADevUsingAI';
const REPO = 'word-search-project';
const BRANCH = 'main';
const ALLOWED_ORIGIN = 'https://adevusingai.github.io';
const ALLOWED_FILES = new Set(['1.csv', '2.csv', '3.csv']);
const MAX_BODY_BYTES = 100000;
function cors(origin) { return {'Access-Control-Allow-Origin':origin===ALLOWED_ORIGIN?ALLOWED_ORIGIN:'null','Access-Control-Allow-Methods':'POST, OPTIONS','Access-Control-Allow-Headers':'Content-Type, X-Admin-Key','Access-Control-Max-Age':'86400','Vary':'Origin'}; }
function json(data,status,origin) { return new Response(JSON.stringify(data),{status:status||200,headers:{'Content-Type':'application/json; charset=utf-8',...cors(origin)}}); }
function decode64(s) { const b=atob(s.replace(/\s/g,'')); return new TextDecoder().decode(Uint8Array.from(b,c=>c.charCodeAt(0))); }
function encode64(s) { const a=new TextEncoder().encode(s); let b=''; for(let i=0;i<a.length;i+=8192)b+=String.fromCharCode(...a.subarray(i,i+8192)); return btoa(b); }
function parseCsv(text) {
  const rows=[]; let row=[],cell='',quoted=false;
  for(let i=0;i<text.length;i++){const ch=text[i];if(quoted){if(ch==='"'&&text[i+1]==='"'){cell+='"';i++;}else if(ch==='"')quoted=false;else cell+=ch;}else if(ch==='"'&&cell==='')quoted=true;else if(ch===','){row.push(cell);cell='';}else if(ch==='\n'){row.push(cell.replace(/\r$/,''));rows.push(row);row=[];cell='';}else cell+=ch;}
  if(cell.length||row.length){row.push(cell.replace(/\r$/,''));rows.push(row);} while(rows.length&&rows[rows.length-1].every(v=>v===''))rows.pop(); return rows;
}
function serializeCsv(rows){return rows.map(row=>row.map(v=>{const s=String(v==null?'':v);return /[",\r\n]/.test(s)?'"'+s.replace(/"/g,'""')+'"':s;}).join(',')).join('\n')+'\n';}
function norm(v){return String(v==null?'':v).normalize('NFKC').replace(/^★\s*/,'').trim().toLocaleLowerCase().replace(/\s+/g,' ');}
function sameRow(a,b){return Array.isArray(a)&&Array.isArray(b)&&a.length===b.length&&a.every((v,i)=>String(v)===String(b[i]));}
async function github(path,token,options){const r=await fetch('https://api.github.com'+path,{...options,headers:{'Accept':'application/vnd.github+json','Authorization':'Bearer '+token,'X-GitHub-Api-Version':'2022-11-28','User-Agent':'Word-Finder-CSV-Sync',...(options&&options.headers||{})}});const d=await r.json().catch(()=>({}));if(!r.ok){const e=new Error(d.message||('GitHub API error: '+r.status));e.status=r.status;throw e;}return d;}
function applyChange(csvText,change){
  const rows=parseCsv(csvText.replace(/^\uFEFF/,''));if(!rows.length)throw Error('CSVが空です。');
  const header=rows[0],data=rows.slice(1),lower=header.map(v=>String(v).trim().toLowerCase());
  const wi=lower.indexOf('word')>=0?lower.indexOf('word'):lower.indexOf('英単語');
  const mi=lower.indexOf('meaning')>=0?lower.indexOf('meaning'):lower.indexOf('日本語の意味');
  if(wi<0||mi<0)throw Error('CSVに word / meaning 列がありません。');
  const checked=(v,label)=>{if(!Array.isArray(v)||v.length!==header.length)throw Error(label+'の列数がCSVと一致しません。');return v.map(x=>String(x==null?'':x));};
  if(!change||!['add','update','delete'].includes(change.type))throw Error('変更操作が不正です。');
  if(change.type==='add'){const row=checked(change.row,'追加行'),w=norm(row[wi]);if(!w||!row[mi].trim())throw Error('英単語と意味は必須です。');if(data.some(r=>r.length>wi&&norm(r[wi])===w))throw Error('同じ英単語がすでに登録されています。');data.push(row);}
  else{const before=checked(change.before,'変更前データ'),w=norm(before[wi]),matches=data.map((r,i)=>({r,i})).filter(x=>x.r.length>wi&&norm(x.r[wi])===w),exact=matches.filter(x=>sameRow(x.r,before));let target;if(exact.length)target=exact[0].i;else if(matches.length===1)target=matches[0].i;else throw Error('対象行を一意に特定できません。最新CSVを読み込み直してください。');
    if(change.type==='delete')data.splice(target,1);else{const after=checked(change.after,'変更後データ'),nw=norm(after[wi]);if(!nw||!after[mi].trim())throw Error('英単語と意味は必須です。');if(nw!==w&&data.some((r,i)=>i!==target&&r.length>wi&&norm(r[wi])===nw))throw Error('変更後の英単語が別の行と重複しています。');data[target]=after;}}
  return serializeCsv([header,...data]);
}
export default {
 async fetch(request,env){
  const origin=request.headers.get('Origin')||'';
  if(request.method==='OPTIONS')return new Response(null,{status:204,headers:cors(origin)});
  if(origin!==ALLOWED_ORIGIN)return json({ok:false,error:'許可されていない接続元です。'},403,origin);
  const url=new URL(request.url);if(url.pathname!=='/sync'||request.method!=='POST')return json({ok:false,error:'Not found'},404,origin);
  if(!env.GITHUB_TOKEN||!env.ADMIN_KEY)return json({ok:false,error:'Workerの秘密情報が未設定です。'},500,origin);
  const supplied=request.headers.get('X-Admin-Key')||'';if(supplied.length!==env.ADMIN_KEY.length||supplied!==env.ADMIN_KEY)return json({ok:false,error:'同期キーが正しくありません。'},401,origin);
  let rawBody;try{rawBody=await request.text();}catch{return json({ok:false,error:'送信データを読み取れません。'},400,origin);}
  if(new TextEncoder().encode(rawBody).byteLength>MAX_BODY_BYTES)return json({ok:false,error:'送信データが大きすぎます。'},413,origin);
  let payload;try{payload=JSON.parse(rawBody);}catch{return json({ok:false,error:'送信データを読み取れません。'},400,origin);}
  if(!payload||payload.version!==1||!ALLOWED_FILES.has(payload.file))return json({ok:false,error:'更新対象またはデータ形式が不正です。'},400,origin);
  try{
   const path='/repos/'+OWNER+'/'+REPO+'/contents/'+payload.file;
   const current=await github(path+'?ref='+BRANCH,env.GITHUB_TOKEN);
   const updated=applyChange(decode64(current.content),payload.change);
   const result=await github(path,env.GITHUB_TOKEN,{method:'PUT',headers:{'Content-Type':'application/json'},body:JSON.stringify({message:'Update '+payload.file+' from Word Finder developer console',content:encode64(updated),sha:current.sha,branch:BRANCH})});
   return json({ok:true,file:payload.file,commit:result.commit&&result.commit.sha||null},200,origin);
  }catch(error){const status=error.status===409||error.status===422?409:400;return json({ok:false,error:error.message||'CSVの更新に失敗しました。'},status,origin);}
 }
};
