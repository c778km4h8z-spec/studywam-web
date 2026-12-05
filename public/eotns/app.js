{
const $=s=>document.querySelector(s);
const fmt=(n,d=2)=>Number(n).toFixed(d);
const big=n=>n>=1e6?(n/1e6).toFixed(2)+' M':n>=1e3?(n/1e3).toFixed(1)+' k':String(n);
function seg(id,cb){const box=$(id);box.addEventListener('click',e=>{const b=e.target.closest('button');if(!b)return;box.querySelectorAll('button').forEach(x=>x.setAttribute('aria-pressed',x===b?'true':'false'));cb(b.dataset.v)})}
function bars(el,rows,max,unit){el.innerHTML=rows.map(r=>'<div class="l">'+r.l+'</div><div class="tr '+(r.c||'')+'"><i style="width:'+Math.max(1,r.v/max*100)+'%"></i></div><div class="v">'+r.t+(unit||'')+'</div>').join('')}

/* steps */
const stp=$('#stp');
function drawStp(){const v=+stp.value,h=v*15/60;$('#stpO').textContent=v+' 步 = '+(h<24?fmt(h,h%1?2:0)+' 小时':fmt(h/24,h%24?1:0)+' 天');$('#stpBar').innerHTML='<i style="width:'+(v/672*100)+'%"></i><i class="rest" style="width:'+((672-v)/672*100)+'%"></i>'}
stp.addEventListener('input',drawStp);$('#stpSeg').addEventListener('click',e=>{const b=e.target.closest('button');if(b){stp.value=b.dataset.v;drawStp()}});drawStp();


/* vibration */
const vs=$('#vib'),vl=$('#vload'),vb=$('#vshock');let shock=false;
vb.addEventListener('click',()=>{shock=!shock;vb.setAttribute('aria-pressed',String(shock));drawVib()});
function drawVib(){const W=vs.clientWidth,H=vs.clientHeight,A=+vl.value,N=800,fs=8000,x=[];let sr=0,a=0,b=0,seed=7;
for(let k=0;k<N;k++){const t=k/fs;seed=seed*16807%2147483647;const nz=(seed/2147483647-.5)*.12;let v=A*Math.sin(2*Math.PI*100*t)+.25*A*Math.sin(2*Math.PI*200*t+1)+nz;
if(shock&&t>.04){const dt=t-.04;v+=1.6*Math.exp(-dt*90)*Math.sin(2*Math.PI*900*dt)}x.push(v);sr+=v*v;a+=v*Math.sin(2*Math.PI*100*t);b+=v*Math.cos(2*Math.PI*100*t)}
const rms=Math.sqrt(sr/N),amp=2*Math.hypot(a,b)/N,be=amp*amp/2,m=2.2,pad=18;
const pts=x.map((v,k)=>(k/(N-1)*(W-8)+4).toFixed(1)+','+(H/2-v/m*(H/2-pad)).toFixed(1)).join(' ');
vs.innerHTML='<line x1="0" x2="'+W+'" y1="'+H/2+'" y2="'+H/2+'" stroke="var(--line)"/><polyline points="'+pts+'" fill="none" stroke="var(--acc)" stroke-width="1.4"/><text x="4" y="14">一个 15 分钟窗口里截取 0.1 秒（示意）</text>';
$('#vloadO').textContent=Math.round(A*100)+'%';$('#vibR').innerHTML='RMS 幅值 <b>'+fmt(rms)+'</b> · 100 Hz 带通能量 <b>'+fmt(be)+'</b>'}
vl.addEventListener('input',drawVib);const vro=new ResizeObserver(drawVib);vro.observe(vs);

/* bottleneck */
function drawB(){const D=+$('#bD').value,r=+$('#br').value,d=512;$('#bDO').textContent=D;$('#brO').textContent=r;const mx=Math.max(D,d);
$('#hourglass').innerHTML=[['输入 D',D],['瓶颈 r',r],['输出 d',d]].map(([l,v])=>'<div style="display:flex;align-items:center;gap:10px;margin:4px 0"><span class="small" style="width:5.5em;flex:none">'+l+' = '+v+'</span><div style="flex:1;display:flex;justify-content:center"><i style="display:block;height:18px;border-radius:4px;background:var(--acc);width:'+(v/mx*100)+'%"></i></div></div>').join('');
const full=D*d,lr=D*r+r*d;$('#bR').innerHTML=r>=Math.min(D,d)?'r 必须小于 min(D, d) 才算“瓶颈”':'直接 D→d 矩阵 <b>'+big(full)+'</b> 个参数；经过瓶颈 <b>'+big(lr)+'</b> 个，是前者的 <b>'+fmt(lr/full*100,0)+'%</b>'}
['#bD','#br'].forEach(i=>$(i).addEventListener('input',drawB));drawB();

/* attention heat */
let mode='attn';const n=10,heat=$('#heat');heat.style.gridTemplateColumns='repeat('+n+',minmax(0,1fr))';
seg('#amode',v=>{mode=v;drawHeat()});
function drawHeat(){const lag=+$('#lag').value,win=+$('#win').value;$('#lagO').textContent=lag+' 步（'+lag*15+' 分钟）';$('#winO').textContent=win+' 步';$('#win').disabled=mode==='cat';
let cells='';
for(let i=0;i<n;i++){const ok=[];for(let j=0;j<n;j++)ok.push(mode==='cat'?j===i:(j<=i&&j>=i-win));
const sc=ok.map((o,j)=>o?Math.exp(-(((i-lag)-j)**2)/0.9):0),s=sc.reduce((p,q)=>p+q,0);
for(let j=0;j<n;j++){const w=s>0?sc[j]/s:0,cl=(!ok[j]?'x':'')+(j===i-lag?' c':'');cells+='<div class="'+cl+'" style="'+(ok[j]?'background:color-mix(in srgb,var(--acc) '+Math.round(8+w*92)+'%,transparent)':'')+'" title="Query '+i+' → Key '+j+': '+fmt(w)+'"></div>'}}
heat.innerHTML=cells;
let msg;if(mode==='cat')msg=lag===0?'滞后为 0 时拼接刚好对上。把滞后拉大试试。':'直接拼接只能把同一时刻放在一起：真正的原因在 '+lag+' 步之前（橙框），模型够不着。';
else if(lag>win)msg='真实滞后 '+lag+' 步 &gt; 掩码窗口 '+win+' 步：原因（橙框）被挡在窗口外，看不到。所以窗口要按“状态响应滞后的范围”来定。';
else msg='每一行的最深色块落在橙框上：负荷在 t 时刻找到了 '+lag*15+' 分钟前的设备变化。';
$('#heatR').innerHTML=msg}
['#lag','#win'].forEach(i=>$(i).addEventListener('input',drawHeat));drawHeat();
function drawGate(){const g=+$('#gate').value,c=.8;$('#gateO').textContent=fmt(g);bars($('#gateBars'),[{l:'负荷主信息 h',v:1,t:'1.00'},{l:'光信息 g × c',v:g*c,t:fmt(g*c),c:'hi'},{l:'融合 u = h + g⊙c',v:1+g*c,t:fmt(1+g*c),c:'mid'}],1.8);}
$('#gate').addEventListener('input',drawGate);drawGate();

/* patches */
const ps=[4,8,12,16,24,48,96];
function drawP(){const p=ps[+$('#patch').value],k=672/p;$('#patchO').textContent=p+' 步（'+fmt(p/4,p%4?2:0)+' 小时）';$('#patches').innerHTML=Array.from({length:k},()=>'<i style="width:calc((100% - '+(k-1)*2+'px)/'+k+')"></i>').join('');$('#patchR').innerHTML='672 步 → <b>'+k+'</b> 个 patch，注意力只要处理 '+k+' 个“词”而不是 672 个点'}
$('#patch').addEventListener('input',drawP);drawP();

/* lora */
function drawL(){const d=+$('#ld').value,r=+$('#lr').value,full=d*d,lo=2*d*r;$('#ldO').textContent=d;$('#lrO').textContent=r+(r===8?'（论文值）':'');
bars($('#loraBars'),[{l:'全量微调 d×d',v:full,t:big(full)},{l:'LoRA 2×d×r',v:lo,t:big(lo),c:'hi'}],full);$('#loraR').innerHTML='LoRA 只训 <b>'+fmt(lo/full*100,2)+'%</b> 的参数'}
['#ld','#lr'].forEach(i=>$(i).addEventListener('input',drawL));drawL();

/* huber */
const hs=$('#hub');
function drawH(){const W=hs.clientWidth,H=hs.clientHeight,dl=+$('#delta').value;$('#deltaO').textContent=fmt(dl);
const ml=30,mb=22,mt=10,X=e=>ml+(e+4)/8*(W-ml-10),ymax=8,Y=v=>H-mb-Math.min(v,ymax)/ymax*(H-mb-mt);
const hub=e=>Math.abs(e)<=dl?e*e/2:dl*(Math.abs(e)-dl/2);let p1='',p2='';
for(let k=0;k<=160;k++){const e=-4+k/20;p1+=X(e).toFixed(1)+','+Y(e*e/2).toFixed(1)+' ';p2+=X(e).toFixed(1)+','+Y(hub(e)).toFixed(1)+' '}
hs.innerHTML='<line x1="'+ml+'" x2="'+(W-10)+'" y1="'+(H-mb)+'" y2="'+(H-mb)+'" stroke="var(--line)"/><polyline points="'+p1+'" fill="none" stroke="var(--q)" stroke-width="2" stroke-dasharray="5 4"/><polyline points="'+p2+'" fill="none" stroke="var(--acc)" stroke-width="2.5"/><text x="'+X(-4)+'" y="'+(H-6)+'">误差 −4</text><text x="'+(X(0)-4)+'" y="'+(H-6)+'">0</text><text x="'+(X(4)-28)+'" y="'+(H-6)+'">+4</text><text x="'+(X(1.9))+'" y="22">平方/2（虚线）</text><text x="'+(X(2.2))+'" y="'+(Y(hub(3.5))-10)+'" style="fill:var(--acc)">Huber</text>';
$('#hubR').innerHTML='一个 5 MW 的离群误差：平方损失记 <b>12.5</b>，Huber(δ='+fmt(dl)+') 只记 <b>'+fmt(hub(5))+'</b>'}
$('#delta').addEventListener('input',drawH);const hro=new ResizeObserver(drawH);hro.observe(hs);

/* table 1 */
const T1=[['XGBoost',1.84,.05,2.49,.07,2.39,.08,3.29,.09,4.42,.12,4.27,.12],['LSTM',1.69,.05,2.26,.07,2.19,.06,3.04,.10,4.08,.13,3.95,.14],['GRU',1.63,.04,2.19,.06,2.11,.07,2.96,.09,3.98,.11,3.82,.11],['Informer',1.51,.04,2.03,.05,1.96,.06,2.72,.07,3.63,.10,3.51,.11],['PatchTST',1.39,.04,1.87,.05,1.80,.05,2.52,.06,3.38,.08,3.25,.09],['TSFM（只用负荷）',1.31,.03,1.76,.04,1.69,.04,2.35,.06,3.15,.08,3.03,.08],['TSFM + 光特征拼接',1.26,.03,1.69,.04,1.62,.04,2.24,.05,3.01,.07,2.89,.07],['本文模型',1.12,.03,1.51,.04,1.45,.04,2.01,.05,2.71,.07,2.60,.07]];
$('#t1').innerHTML='<thead><tr><th>模型</th><th>1h MAE</th><th>1h RMSE</th><th>1h MAPE</th><th>24h MAE</th><th>24h RMSE</th><th>24h MAPE</th></tr></thead><tbody>'+T1.map((r,k)=>'<tr'+(k===7?' class="me"':'')+'><td>'+r[0]+'</td>'+[0,1,2,3,4,5].map(c=>'<td>'+fmt(r[1+2*c])+' ± '+fmt(r[2+2*c])+'</td>').join('')+'</tr>').join('')+'</tbody>';
let met=0,rh=1;const munit=['MW','MW','%'];
function drawR(){const c=rh*3+met,mx=Math.max(...T1.map(r=>r[1+2*c]));bars($('#rBars'),T1.map((r,k)=>({l:r[0],v:r[1+2*c],t:fmt(r[1+2*c]),c:k===7?'hi':k===6?'mid':''})),mx,' '+munit[met])}
seg('#rMet',v=>{met=+v;drawR()});seg('#rHz',v=>{rh=+v;drawR()});drawR();

/* ablation */
const FC=[['只用负荷',1.31,2.35],['负荷 + 温度',1.22,2.19],['负荷 + 振动',1.25,2.27],['全部光信号融合',1.12,2.01]];
const AB=[['去掉光感知输入',1.31,2.35],['交叉注意力换成直接拼接',1.26,2.24],['去掉低秩瓶颈',1.19,2.13],['去掉门控融合',1.17,2.11],['去掉多时域联合训练',1.16,2.10]],FULL=[1.12,2.01];
let ah=1;
function drawA(){const i=ah+1;bars($('#fBars'),FC.map((r,k)=>({l:r[0],v:r[i],t:fmt(r[i]),c:k===3?'hi':''})),FC[0][i],' MW');
const rows=AB.map(r=>({l:r[0],d:r[i]-FULL[ah],a:r[i]})).sort((p,q)=>q.d-p.d);bars($('#mBars'),rows.map(r=>({l:r.l,v:r.d,t:'+'+fmt(r.d)+'（'+fmt(r.a)+'）',c:r.l.includes('拼接')?'hi':''})),rows[0].d,'')}
seg('#aHz',v=>{ah=+v;drawA()});drawA();

/* transfer */
const TR=[[['不适配',1.80,3.20],['全量微调',1.43,2.62],['LoRA 适配',1.38,2.45]],[['不适配',1.69,3.04],['全量微调',1.34,2.54],['LoRA 适配',1.29,2.37]]];
let tt=0,th=1;
function drawT(){const d=TR[tt],i=th+1;bars($('#tBars'),d.map((r,k)=>({l:r[0],v:r[i],t:fmt(r[i]),c:k===2?'hi':''})),d[0][i],' MW');
$('#tR').innerHTML='LoRA 比不适配低 <b>'+fmt((d[0][i]-d[2][i])/d[0][i]*100,1)+'%</b>，比全量微调低 <b>'+fmt((d[1][i]-d[2][i])/d[1][i]*100,1)+'%</b>'}
seg('#tTask',v=>{tt=+v;drawT()});seg('#tHz',v=>{th=+v;drawT()});drawT();
const RB=[['正常',2.25,1.93],['极端天气',3.45,3.01],['设备异常',3.55,2.79]];
$('#robust').innerHTML=RB.map(r=>'<div style="margin-top:10px"><div style="font-weight:600">'+r[0]+' <span class="small">误差降低 '+fmt((r[1]-r[2])/r[1]*100,1)+'%</span></div><div class="bars" style="margin-top:4px"><div class="l small">只用负荷 TSFM</div><div class="tr"><i style="width:'+r[1]/3.6*100+'%"></i></div><div class="v">'+fmt(r[1])+' MW</div><div class="l small">本文模型</div><div class="tr hi"><i style="width:'+r[2]/3.6*100+'%"></i></div><div class="v">'+fmt(r[2])+' MW</div></div></div>').join('');
}
