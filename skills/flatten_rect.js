// @description 按四个hay_block定位矩形，挖掉矩形内高度>=干草块高度的所有方块（保留干草块），够不着才移动的修正版，后台长任务
// @longRunning true
let hay=[]; try{hay=await api.findBlocks(['hay_block'],64,128);}catch(e){}
if(!hay||hay.length<2) return {ok:false,error:'找不到干草块定位矩形',count:hay?hay.length:0};
const xs=hay.map(b=>b.x), zs=hay.map(b=>b.z), ys=hay.map(b=>b.y);
const x1=Math.min(...xs), x2=Math.max(...xs), z1=Math.min(...zs), z2=Math.max(...zs), baseY=Math.min(...ys);
const haySet=new Set(hay.map(b=>`${b.x},${b.y},${b.z}`));
api.setStatus(`开始平整矩形 ${x1}~${x2}, ${z1}~${z2} 高度>=${baseY}`);
function topAt(x,z){ for(let y=baseY+12;y>=baseY;y--){const b=api.blockAt(x,y,z); if(b&&b.name&&b.name!=='air') return {y,name:b.name};} return null; }
function distTo(x,z){ const p=api.getPos(); return p?Math.hypot(p.x-x,p.z-z):999; }
let dug=0, failed=0, colsDone=0;
const total=(x2-x1+1)*(z2-z1+1);
async function ensureNear(x,z,topY){
  if(distTo(x,z)<=3.2) return true;
  for(let attempt=0;attempt<2;attempt++){
    try{ await api.goto(x, topY+1, z, 2.5); }catch(e){}
    if(distTo(x,z)<=3.8) return true;
  }
  return distTo(x,z)<=4.2;
}
for(let xi=x1; xi<=x2; xi++){
  if(api.isCancelled()) return {ok:false,stopped:true,dug,colsDone,total};
  const zList=[]; for(let zi=z1;zi<=z2;zi++) zList.push(zi);
  if(((xi-x1)%2)===1) zList.reverse();
  for(const zi of zList){
    if(api.isCancelled()) return {ok:false,stopped:true,dug,colsDone,total};
    colsDone++;
    if(haySet.has(`${xi},${baseY},${zi}`)) continue;
    let guard=0;
    while(guard++<14){
      if(api.isCancelled()) return {ok:false,stopped:true,dug,colsDone,total};
      const t=topAt(xi,zi);
      if(!t) break;
      if(haySet.has(`${xi},${t.y},${zi}`)) break;
      if(/water|lava|bedrock/.test(t.name)) break;
      const near=await ensureNear(xi,zi,t.y);
      if(!near){ failed++; break; }
      let ok=false;
      try{ ok=await api.digAt(xi,t.y,zi); }catch(e){ ok=false; }
      if(ok){ dug++; if(dug%80===0){ api.setStatus(`平整中 已挖${dug} 进度${colsDone}/${total}列`); try{await api.collectDrops(6);}catch(e){} } }
      else {
        try{ await api.goto(xi,t.y+1,zi,2); }catch(e){}
        const t2=topAt(xi,zi);
        if(!t2||haySet.has(`${xi},${t2.y},${zi}`)) break;
        let ok2=false; try{ ok2=await api.digAt(xi,t2.y,zi); }catch(e){}
        if(ok2){ dug++; } else { failed++; break; }
      }
    }
    if(colsDone%150===0) api.setStatus(`平整中 已挖${dug} 进度${colsDone}/${total}列`);
  }
}
try{await api.collectDrops(6);}catch(e){}
api.setStatus('矩形平整完成');
return {ok:true,dug,failed,colsDone,total,x1,x2,z1,z2,baseY};
