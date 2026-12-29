// @description 按四个hay_block定位矩形分小批从低处往上挖掉高度>=干草块高度的方块并核对，只跳过床和干草块，支持args:{limit,timeMs,startX,startZ}，自动补工具
const A=args||{}; const LIMIT=A.limit||40; const TIME_LIMIT=A.timeMs||35000; const start=Date.now();
let inv0=api.getInventory();
if((inv0.stick||0)<3 && (inv0.oak_planks||0)>=2){ try{await api.craft('stick',4);}catch(e){} inv0=api.getInventory(); }
for(const t of ['stone_shovel','stone_pickaxe','stone_axe']){ inv0=api.getInventory(); if(!inv0[t]){ try{await api.craft(t,1);}catch(e){} } }
let x1=23,x2=58,z1=-66,z2=-32,baseY=64;
let haySet=new Set(['23,64,-66','23,64,-32','58,64,-66','58,64,-32']);
try{ const hay=await api.findBlocks(['hay_block'],64,128); if(hay&&hay.length>=4){ const xs=hay.map(b=>b.x),zs=hay.map(b=>b.z),ys=hay.map(b=>b.y); x1=Math.min(...xs);x2=Math.max(...xs);z1=Math.min(...zs);z2=Math.max(...zs);baseY=Math.min(...ys); haySet=new Set(hay.map(b=>`${b.x},${b.y},${b.z}`)); } }catch(e){}
const numZ=z2-z1+1;
function orderPos(x,z){ const idx=x-x1; const within=((idx%2)===1)?(z2-z):(z-z1); return idx*numZ+within; }
let cursorPos=-1; if(A.startX!=null&&A.startZ!=null) cursorPos=orderPos(A.startX,A.startZ);
function isBed(name){ return /_bed$/.test(name); }
function distXZ(x,z){ const p=api.getPos(); return p?Math.hypot(p.x-x,p.z-z):999; }
async function equipFor(name){
  let want=null;
  if(/log|wood|leaves|planks|fence|chest|crafting_table|door|trapdoor/.test(name)) want='stone_axe';
  else if(/grass_block|dirt|sand|gravel|clay|mud|podzol|mycelium|snow_block|vine|farmland/.test(name)) want='stone_shovel';
  else if(/stone|cobble|andesite|diorite|granite|deepslate|_ore|brick|furnace/.test(name)) want='stone_pickaxe';
  if(want){ let held=null; try{held=api.heldItem();}catch(e){} if(held!==want){ try{await api.equip(want);}catch(e){} } }
}
async function tryDig(x,y,z,name){
  await equipFor(name);
  try{await api.lookAt(x,y,z);}catch(e){}
  let ok=false; try{ok=await api.digAt(x,y,z);}catch(e){ok=false;}
  const after=api.blockAt(x,y,z);
  return ok&&(!after||after.name==='air'||after.name!==name);
}
api.setStatus('平整矩形分批中');
let verified=0,failed=0,skippedBed=0,colsChecked=0,moveFails=0;
let bedSamples=[]; let nextX=null,nextZ=null,done=false;
outer:
for(let xi=x1;xi<=x2;xi++){
  const zList=[]; for(let zi=z1;zi<=z2;zi++) zList.push(zi); if(((xi-x1)%2)===1) zList.reverse();
  for(const zi of zList){
    if(orderPos(xi,zi)<cursorPos) continue;
    if(verified>=LIMIT||Date.now()-start>TIME_LIMIT){nextX=xi;nextZ=zi;break outer;}
    colsChecked++;
    if(haySet.has(`${xi},${baseY},${zi}`)) continue;
    let guard=0;
    while(guard++<20){
      if(verified>=LIMIT||Date.now()-start>TIME_LIMIT){nextX=xi;nextZ=zi;break outer;}
      let target=null;
      for(let y=baseY;y<=baseY+14;y++){ const b=api.blockAt(xi,y,zi); if(b&&b.name&&b.name!=='air'&&!haySet.has(`${xi},${y},${zi}`)){ target={y,name:b.name}; break; } }
      if(!target) break;
      if(isBed(target.name)){skippedBed++; if(bedSamples.length<20)bedSamples.push({x:xi,z:zi,y:target.y,name:target.name}); break;}
      if(/water|lava|bedrock/.test(target.name)){failed++; break;}
      if(distXZ(xi,zi)>2.6){
        let moved=false;
        for(let a=0;a<3&&!moved;a++){
          try{await api.goto(xi,baseY+1,zi,1.5);}catch(e){}
          if(distXZ(xi,zi)<=3.0) moved=true;
          else { try{await api.goto(xi,target.y+1,zi,1.5);}catch(e){} if(distXZ(xi,zi)<=3.0) moved=true; }
        }
        if(!moved){ moveFails++; failed++; break; }
      }
      let dugOk=await tryDig(xi,target.y,zi,target.name);
      if(!dugOk){
        try{await api.goto(xi,target.y+1,zi,1.2);}catch(e){}
        dugOk=await tryDig(xi,target.y,zi,target.name);
      }
      if(dugOk){ verified++; if(verified%40===0){api.say(`主人，平整中，已挖${verified}块，位置${xi},${zi}`); try{await api.collectDrops(6);}catch(e){}} }
      else {failed++; break;}
    }
  }
}
if(nextX==null) done=true;
try{await api.collectDrops(6);}catch(e){}
return {ok:true,done,verified,failed,moveFails,skippedBed,bedSamples,colsChecked,nextX,nextZ,x1,x2,z1,z2,baseY,elapsedMs:Date.now()-start,inv:api.getInventory(),pos:api.getPos()};
