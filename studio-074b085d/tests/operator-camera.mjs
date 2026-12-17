import * as THREE from '../vendor/three/three.module.js';
import fs from 'node:fs';
import assert from 'node:assert/strict';
const app=fs.readFileSync(new URL('../index.html',import.meta.url),'utf8');
const code=app.split('// ---------- operator mode:')[1].split('// ---------- toolbar wiring')[0];
const elements=new Map();
function fakeEl(){return {hidden:false,inert:false,children:[],classList:{toggle(){}},style:{},textContent:'',value:'',addEventListener(){},blur(){},setPointerCapture(){},releasePointerCapture(){}}}
function $(s){if(!elements.has(s))elements.set(s,fakeEl());return elements.get(s);}
const dom=fakeEl(), doc={activeElement:null};
const settings={duration:2,fps:24};
const shotCam=new THREE.PerspectiveCamera();shotCam.rotation.order='YXZ';shotCam.position.set(0,1.6,6);
const cam={keys:[{t:0,pos:[0,1.6,6],rot:[0,0,0],focal:35},{t:2,pos:[0,1.6,3],rot:[0,0,0],focal:35}],interp:'linear',lookAt:'hero',trackPt:'center',focal:35,takes:[]};
const objects=new Map([['hero',{name:'Герой',id:'hero',keys:[{t:0,pos:[0,0,0]},{t:2,pos:[2,0,0]}]}]]);
const before=JSON.stringify(objects.get('hero').keys);
const original=JSON.stringify(cam.keys);
let actualTime=0;
const factory=new Function('THREE','$','renderer','settings','cam','shotCam','objects','document','window','assert',
`
const R2D=180/Math.PI,D2R=Math.PI/180;
let time=0, viewMode='editor', playing=false, recording=false, flyMoved=false, shotOrbiting=false, selKey=null, commits=0, objectTime=0;
const held=new Set(),controls={},transform={},yawGizmo={};
const esc=String, editingText=()=>false;
function camPose(){return {pos:shotCam.position.toArray(),rot:[shotCam.rotation.x*R2D,shotCam.rotation.y*R2D,shotCam.rotation.z*R2D],focal:cam.focal}}
function setCamPose(p){shotCam.position.fromArray(p.pos);shotCam.rotation.set(...p.rot.map(a=>a*D2R),'YXZ');cam.focal=p.focal}
function setFocal(f){cam.focal=f}
function applyObjectTime(t){objectTime=t}
function trackPoint(){return new THREE.Vector3(objectTime,1,0)}
function setTime(t){time=t;applyObjectTime(t);if(cam.keys.length)setCamPose(cam.keys[0]);if(cam.lookAt)shotCam.lookAt(trackPoint())}
function setViewMode(m){viewMode=m}
function updateHint(){} function syncUiButtons(){} function updateTimeUI(){} function drawTimeline(){} function resetShotTarget(){} function select(){} function commit(){commits++}
function toast(){} function togglePlay(){} function recordFlow(){}
// Exchange the real operator module's DOM with simple stubs, retaining real Three.js math.
`+code.slice(code.indexOf('\n'))+
`
return {op,opStage,opStart,opUpdate,opTogglePause,opFinish,opSelectTake,opCancel,opClose,opSimplify,opSnapshot,
  time:()=>time,objectTime:()=>objectTime,pose:camPose,commits:()=>commits};
`);
const api=factory(THREE,$,{domElement:dom},settings,cam,shotCam,objects,doc,{addEventListener(){}},assert);
api.opStage();
assert.equal(api.op.phase,'stage');assert.equal(api.op.target,'hero');
api.op.target=null;api.op.rate=.25;
api.op.keys.add('KeyD');for(let i=0;i<30;i++)api.opUpdate(1/60);
api.opStart();api.op.keys.add('KeyW');
for(let i=0;i<120;i++)api.opUpdate(1/60);
assert(Math.abs(api.time()-.5)<1e-8);assert(Math.abs(api.objectTime()-.5)<1e-8);
const halt=api.time();api.opTogglePause();api.opUpdate(.1);assert.equal(api.time(),halt);api.opTogglePause();
api.op.keys.add('KeyA');api.op.yaw+=.6;for(let i=0;i<360;i++)api.opUpdate(1/60);
assert.equal(api.op.phase,'review');assert.equal(cam.takes.length,2);
assert.equal(cam.takes[1].end,2);assert.equal(cam.keys[0].t,0);assert.equal(cam.keys.at(-1).t,2);
assert.notDeepEqual(cam.keys[0].pos,cam.keys.at(-1).pos);
assert(cam.keys.some((p,i)=>i>0&&Math.abs(p.rot[1]-cam.keys[0].rot[1])>10));
assert.equal(JSON.stringify(objects.get('hero').keys),before);
for(let i=1;i<cam.keys.length;i++)assert(cam.keys[i].t>cam.keys[i-1].t);
api.opSelectTake('original');assert.equal(JSON.stringify(cam.keys),original);
api.opStage();api.op.rate=1;api.opStart();api.op.keys.add('KeyE');for(let i=0;i<24;i++)api.opUpdate(1/60);api.opFinish(false);
assert.equal(cam.takes.length,3);assert(Math.abs(cam.takes[2].end-.4)<1e-8);assert.equal(JSON.stringify(objects.get('hero').keys),before);
const saved=JSON.stringify(cam.keys), pose=api.pose();api.opStage();api.op.keys.add('KeyS');api.opUpdate(.1);api.opCancel();assert.equal(JSON.stringify(cam.keys),saved);assert.equal(api.op.phase,'closed');
const simple=api.opSimplify(Array.from({length:501},(_,i)=>({t:i/100,pos:[i/100,0,0],rot:[0,0,0],focal:35})));assert.equal(simple.length,2);
console.log('PASS: real Three.js camera math; 0.25x rehearsal; scene-time sampling; pause; full/partial takes; original preservation; cancel; key simplification; unchanged object tracks');

// Regression: adding/removing a second movement key should curve smoothly, not kick.
function diagonalRun(fps){
  api.opStage(); api.op.target=null; api.op.speed=3; api.op.smooth=.18;
  shotCam.position.set(0,4,0);shotCam.rotation.set(0,0,0,'YXZ');
  api.op.yaw=api.op.pitch=api.op.roll=0;
  const dt=1/fps, step=n=>{for(let i=0;i<n;i++)api.opUpdate(dt);};
  api.op.keys.add('KeyW');step(fps*2);
  assert(Math.abs(api.op.velocity.z+3)<.001);
  const old=api.op.velocity.clone();
  api.op.keys.add('KeyD');step(1);
  const kick=api.op.velocity.distanceTo(old);
  if(fps===60)assert(kick<.015, 'diagonal velocity kick: '+kick);
  step(fps*2-1);
  assert(Math.abs(api.op.velocity.x-3/Math.sqrt(2))<.002);
  assert(Math.abs(api.op.velocity.length()-3)<.002);
  api.op.keys.delete('KeyD');step(fps*2);
  assert(Math.abs(api.op.velocity.x)<.001);assert(Math.abs(api.op.velocity.z+3)<.001);
  api.op.keys.delete('KeyW');step(fps*2);
  assert(api.op.velocity.length()<.001);
  const position=shotCam.position.clone();api.opCancel();return {position,kick};
}
const d30=diagonalRun(30),d60=diagonalRun(60),d120=diagonalRun(120);
assert(d30.position.distanceTo(d60.position)<1e-8);
assert(d120.position.distanceTo(d60.position)<1e-8);
console.log('PASS: diagonal key transitions, continuous acceleration, no speed boost, soft release, equal paths at 30/60/120 Hz; first-frame velocity change at 60Hz:',d60.kick.toFixed(5),'m/s');
