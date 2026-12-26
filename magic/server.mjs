// Node 20+; isolated demo. No payment, image transfer, or external generation.
import {createServer} from 'node:http';
import {readFile} from 'node:fs/promises';
import {randomUUID} from 'node:crypto';
const orders=new Map();
const catalog=Object.freeze({'winter-v1':{priceRub:1490,duration:30,resolution:'720p',promptVersion:null}});
const providers=Object.freeze({
  'fal-happywan':{model:'alibaba/happy-wan/reference-to-video',maxSeconds:45,usdPerSecond720p:0.10},
  'fal-seedance':{model:'bytedance/seedance-2.0/reference-to-video',maxSeconds:15,usdPerSecond720p:0.3024},
  'higgsfield':{model:null,maxSeconds:null,usdPerSecond720p:null},
  'alibaba-direct':{model:'happywan',maxSeconds:45,usdPerSecond720p:null}
});
const port=Number(process.env.PORT||8787);
function send(res,code,body){res.writeHead(code,{'Content-Type':'application/json; charset=utf-8','Cache-Control':'no-store','X-Content-Type-Options':'nosniff'});res.end(JSON.stringify(body));}
async function json(req){let size=0;const chunks=[];for await(const chunk of req){size+=chunk.length;if(size>4096)throw Error('body too large');chunks.push(chunk);}return JSON.parse(Buffer.concat(chunks).toString('utf8'));}
function purge(){const now=Date.now();for(const [id,o] of orders)if(now-o.createdAt>3600000)orders.delete(id);}
createServer(async(req,res)=>{
  const path=new URL(req.url,'http://localhost').pathname;
  try{
    if(req.method==='GET'&&(path==='/'||path==='/magic/'||path==='/magic/index.html')){const page=await readFile(new URL('./index.html',import.meta.url));res.writeHead(200,{'Content-Type':'text/html; charset=utf-8','Cache-Control':'no-store','X-Content-Type-Options':'nosniff'});return res.end(page);}
    if(req.method==='GET'&&/^\/(magic\/)?api\/demo\/catalog$/.test(path))return send(res,200,{mode:'demo',catalog,providers});
    if(req.method==='POST'&&/^\/(magic\/)?api\/demo\/orders$/.test(path)){
      purge();if(orders.size>=1000)return send(res,503,{error:'demo capacity'});
      if(!req.headers['content-type']?.startsWith('application/json'))return send(res,415,{error:'JSON required'});
      const body=await json(req);
      if(!body||typeof body!=='object'||body.template!=='winter-v1'||body.consent!==true||Object.keys(body).some(k=>!['template','consent'].includes(k)))return send(res,400,{error:'demo accepts template and consent only; do not send personal data'});
      const order={id:randomUUID(),template:body.template,priceRub:catalog[body.template].priceRub,status:'demo_created',createdAt:Date.now(),paymentEnabled:false,generationEnabled:false};
      orders.set(order.id,order);return send(res,201,order);
    }
    if(req.method==='GET'&&/^\/(magic\/)?api\/demo\/orders\/[a-f0-9-]{36}$/.test(path)){purge();const order=orders.get(path.split('/').pop());return order?send(res,200,order):send(res,404,{error:'not found'});}
    return send(res,404,{error:'not found'});
  }catch{return send(res,400,{error:'invalid request'});}
}).listen(port,'127.0.0.1',()=>console.log('MAGIC demo at http://127.0.0.1:'+port+'/magic/'));
