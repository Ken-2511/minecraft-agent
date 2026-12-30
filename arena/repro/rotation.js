// Why blocks sometimes face the wrong way: right after a teleport (login, respawn, /tp, server correction) the server
// throws away ONE movement packet. It happens when the bot first turns by less than 10 degrees without moving (the
// server applies that but doesn't note it) and then turns further: that second turn is lost, and mineflayer never
// repeats it. ViaProxy forwards the packet fine; it is Paper (CraftBukkit's `justTeleported` check in
// ServerGamePacketListenerImpl) that drops it. Cases A and F should be the only ones that fail: a big turn alone (F)
// doesn't use the drop up, a small one followed by a big one (G) does. maomao/inside/playd.js does G after every teleport.
// Usage: node arena/repro/rotation.js [rounds]
const P = require('path').join(__dirname, '..') + '/'; const {ArenaServer,sleep}=require(P+'server'); const {CAT,WORLD_SETUP,seatCat}=require(P+'student');
const N=Number(process.argv[2]||8);
(async()=>{const s=new ArenaServer(); try{ await s.start([CAT]); await s.run([...WORLD_SETUP,'forceload add -16 -16 16 16']); await sleep(800);
 const rot=async()=>{const w=s.waitLine(/entity data: \[/,4000); s.paper.stdin.write(`data get entity ${CAT} Rotation\n`); const m=(await w).match(/\[([-\d.E]+)f, ([-\d.E]+)f\]/); return [+m[1],+m[2]];};
 const {bot}=await seatCat(s,{start:[0,0,2]},0); await sleep(500);
 const look=async(yaw,pitch)=>{bot._client.write('look',{yaw,pitch,onGround:true,flags:{onGround:true,hasHorizontalCollision:undefined}}); await sleep(60);};
 const tp=async()=>{await s.run([`tp ${CAT} 0.5 -60 2.5 0 0`]); await sleep(300);};
 const near=(r,y,p)=>Math.abs(r[0]-y)<1&&Math.abs(r[1]-p)<1;
 const cases={
  'A 传送 → 小转8° → 大转':      [true,[[8,0],[100,30]],[100,30]],
  'B 传送 → 大转':               [true,[[100,30]],[100,30]],
  'C 不传送 → 小转8° → 大转':    [false,[[8,0],[100,30]],[100,30]],
  'D 传送 → 小转 → 大转 → 再大转': [true,[[8,0],[100,30],[-60,10]],[-60,10]],
  'E 传送 → 中转12° → 大转':     [true,[[12,0],[100,30]],[100,30]],
  'F 传送 → 大转 → 小转 → 大转':   [true,[[100,30],[108,30],[-60,10]],[-60,10]],
  'G 传送 → 空转 → 小转 → 大转':   [true,[[0,8],[90,8],[0,0],[8,0],[100,30]],[100,30]],
 };
 const res={}; for(let k=0;k<N;k++) for(const [n,[t,looks,want]] of Object.entries(cases)){
  if(t) await tp(); else { await tp(); await look(8,0); await look(90,20); await look(0,0); await sleep(100); } // C: use up whatever the teleport left behind first
  for(const l of looks) await look(...l); await sleep(120); const r=await rot(); (res[n] ||= []).push(near(r,...want)?'ok':`停在${r}`); }
 for(const [n,r] of Object.entries(res)) console.log('RESULT',n,`采用 ${r.filter(x=>x==='ok').length}/${r.length}`,[...new Set(r.filter(x=>x!=='ok'))].join(' | '));
 }catch(e){console.log('ERR',e.stack)} await s.stop(); process.exit(); })();
