import {riverwalk} from './riverwalk.js'
import {skyline} from './skyline.js'
import {letterHouse} from './letterHouse.js'
import {places,clearSite,streetDistance,obstacles} from './places.js'
import {buildDistricts} from './districts.js'
import {paint,streamMirror} from './pigment.js'
import {winterArt} from './winterArt.js'
import {createRailway} from './snowLife.js'
import {buildRoom} from './snowRooms.js'
import {createPaths, stream, shore, onDeck} from './snowPaths.js'
import * as T from 'three'
import {mergeGeometries} from 'three/addons/utils/BufferGeometryUtils.js'
import {RoundedBoxGeometry} from 'three/addons/geometries/RoundedBoxGeometry.js'
import {createRng} from './widgets/planet/data/prng.js'

export function runPost(canvas, read, reduced, changeRoom, notify, onOrbit=()=>{}){
 const rng=createRng(2425), {sin,cos,PI,abs,exp,max,min}=Math
 const scene=new T.Scene(), camera=new T.PerspectiveCamera(44,1,.05,110)
 const renderer=new T.WebGLRenderer({canvas,antialias:true})
 renderer.shadowMap.enabled=true
 renderer.shadowMap.type=T.PCFSoftShadowMap
 scene.fog=new T.FogExp2(0x486693,.033)
 const V=(...a)=>new T.Vector3(...a)
 function group(parent,x=0,y=0,z=0){
   const g=new T.Group(); parent.add(g); g.position.set(x,y,z); return g
 }
 const fixed=group(scene),lit=new T.MeshStandardMaterial({vertexColors:true,roughness:.9}),bright=new T.MeshBasicMaterial({vertexColors:true})
 const cube=new T.BoxGeometry(), round=new RoundedBoxGeometry(1,1,1,2,.13),sphere=new T.SphereGeometry(1,12,9),cylinder=new T.CylinderGeometry(1,1,1,16)
 function shape(p,geo,color,x,y,z,w,h,d,glow=false){
   const o=new T.Mesh(geo,glow?bright:lit)
   o.userData.color=new T.Color(color)
   o.position.set(x,y,z);o.scale.set(w,h,d);p.add(o);return o
 }
 // Small trim and berries use fewer segments, while the hero shapes keep their silhouette.
 const trim=new RoundedBoxGeometry(1,1,1,1,.13),berry=new T.SphereGeometry(1,8,6)
 const twig=new T.CylinderGeometry(1,1,1,8)
 const box=(p,...a)=>shape(p,cube,...a)
 const soft=(p,c,x,y,z,w,h,d,glow)=>shape(p,max(w,h,d)<.66?trim:round,c,x,y,z,w,h,d,glow)
 const ball=(p,c,x,y,z,w,h,d,glow)=>shape(p,max(w,h,d)<.16?berry:sphere,c,x,y,z,w,h,d,glow)
 function rod(p,c,a,b,r){
   const m=a.clone().lerp(b,.5)
   const o=shape(p,r<.075?twig:cylinder,c,...m.toArray(),r,a.distanceTo(b),r)
   o.quaternion.setFromUnitVectors(V(0,1,0),b.clone().sub(a).normalize())
   return o
 }
 // Bake static pieces per material, keeping animated joints separate.
 function bake(root){
   root.updateWorldMatrix(true,true)
   const inv=root.matrixWorld.clone().invert(), batches=new Map()
   root.traverse(o=>{
     if(!o.isMesh)return
     const transform=new T.Matrix4().multiplyMatrices(inv,o.matrixWorld)
     const geo=o.geometry.clone().applyMatrix4(transform)
     // Keep shared vertices indexed. Rounded boxes arrive without an index.
     if(!geo.index)geo.setIndex(Array.from({length:geo.attributes.position.count},(_,i)=>i))
     const colors=new Float32Array(geo.attributes.position.count*3)
     for(let i=0;i<colors.length;i+=3)o.userData.color.toArray(colors,i)
     geo.setAttribute('color',new T.BufferAttribute(colors,3))
     // Cull distant streets independently in both the main view and the river reflection.
     const e=transform.elements
     const cell=root===fixed?Math.floor(e[12]/7)+','+Math.floor(e[14]/7):''
     const key=o.material.id+':'+cell
     if(!batches.has(key))batches.set(key,{mat:o.material,gs:[]})
     batches.get(key).gs.push(geo)
   })
   root.clear()
   for(const {mat,gs} of batches.values()){
     const mesh=new T.Mesh(mergeGeometries(gs),mat)
     mesh.castShadow=mesh.receiveShadow=mat===lit
     root.add(mesh)
   }
 }
 const snow=0xe7efff,wood=0x793e32,gold=0xfaa750,cream=0xffe2a0,wine=0xb52b38,green=0x17505a
 const dusk=new T.HemisphereLight(0xbad4fc,0x9268b0,1.02)
 const moon=new T.DirectionalLight(0xb3cfff,2)
 moon.position.set(-9,15,-6);moon.castShadow=true
 Object.assign(moon.shadow.camera,{left:-16,right:16,top:16,bottom:-16,near:.5,far:48})
 moon.shadow.mapSize.set(2048,2048);moon.shadow.normalBias=.025
 scene.add(dusk,moon)
 function lamp(x,y,z,power=13,range=5){
   const l=new T.PointLight(0xff993c,power,range);l.position.set(x,y,z);scene.add(l)
 }
 const tex=document.createElement('canvas');tex.width=tex.height=128
 const ctx=tex.getContext('2d'),grad=ctx.createRadialGradient(64,64,0,64,64,64)
 for(const [k,a] of [[0,1],[.16,.48],[.44,.14],[1,0]])grad.addColorStop(k,'rgba(255,255,255,'+a+')')
 ctx.fillStyle=grad;ctx.fillRect(0,0,128,128)
 const haze=new T.CanvasTexture(tex)
 function halo(x,y,z,size,color=0xffad48,opacity=.65){
   const s=new T.Sprite(new T.SpriteMaterial({map:haze,color,transparent:true,opacity,depthWrite:false,blending:T.AdditiveBlending}))
   s.position.set(x,y,z);s.scale.setScalar(size);scene.add(s);return s
 }
 const daylight={value:0},sunset={value:0}
 const sky=new T.Mesh(new T.SphereGeometry(102,48,32),new T.ShaderMaterial({
   side:T.BackSide,uniforms:{t:{value:0},daylight,sunset},
   vertexShader:'varying vec3 v;void main(){v=position;gl_Position=projectionMatrix*modelViewMatrix*vec4(position,1.);}',
   fragmentShader:`varying vec3 v; uniform float t,daylight,sunset;
   void main(){
     vec3 d=normalize(v);
     float x=d.x, y=d.y;
     vec3 col=mix(vec3(.38,.48,.75),vec3(.018,.047,.16),smoothstep(-.02,.35,y));
     float a=y-.25-.049*sin(x*7.+t*.14)-.045*cos(x*4.-t*.12);
     col+=vec3(.035,.39,.31)*exp(-abs(a)*13.)*smoothstep(-.025,.02,a)*(.82+.13*sin(x*91.+y*29.+t*.2));
     vec3 noon=mix(vec3(.93,.93,.89),vec3(.23,.62,.88),smoothstep(.0,.5,y));
     vec3 amber=mix(vec3(1.,.68,.43),vec3(.29,.36,.64),smoothstep(.0,.52,y));
     col=mix(mix(col,noon,daylight),amber,sunset);
     float disk=distance(d,normalize(vec3(-.26,.24,-1.)));
     col+=vec3(1.,.86,.54)*(daylight+sunset)*(.69*exp(-disk*12.)+.7*(1.-smoothstep(.042,.048,disk)));
     vec2 skyUV=d.xy-vec2(-.031,.237);
     float moonD=length(skyUV);
     float crescent=(1.-smoothstep(.028,.0295,moonD))*smoothstep(.026,.028,length(skyUV-vec2(.012,.009)));
     float night=(1.-daylight)*(1.-sunset)*step(d.z,0.);
     col+=night*vec3(1.,.84,.51)*(.23*exp(-moonD*16.)+.92*crescent);
     gl_FragColor=vec4(col,1.);
   }`
 }))
 scene.add(sky)
 const stars=[]
 for(let i=0;i<1100;i++)stars.push(rng()*90-45,rng()*24+2,-48)
 function points(coords,size,c){
   const g=new T.BufferGeometry().setAttribute('position',new T.Float32BufferAttribute(coords,3))
   const dots=new T.Points(g,new T.PointsMaterial({map:haze,size:size*2.6,color:c,fog:false,transparent:true,opacity:.85,depthWrite:false}))
   scene.add(dots);return dots
 }
 const nightStars=points(stars,.14,0xfff6d9)
 const hill=(x,z)=>3.9*exp(-((x+7)**2+(z+18)**2)/55)
 const trunks=[]
 function land(x,z){
   const edge=abs(z-stream(x))
   const ridge=.08*sin(x*1.2+z*.8)+.08*cos(z*1.7)+hill(x,z)+max(0,abs(x)-5)*.1
   const bank=min(1,max(0,(edge-1.21)/.72),max(0,shore(x,z)*20))
   return -.91+(ridge+.91)*bank
 }
 const ground=new T.PlaneGeometry(58,48,260,240).rotateX(-PI/2).translate(0,0,-8)
 const pos=ground.attributes.position
 for(let i=0;i<pos.count;i++)pos.setY(i,land(pos.getX(i),pos.getZ(i)))
 ground.computeVertexNormals()
 const tints=[]
 for(let i=0;i<pos.count;i++){
   const x=pos.getX(i),z=pos.getZ(i)
   const dist=streetDistance(x,z)+.094*sin(3*x+2*z)
   const blend=(1-T.MathUtils.smoothstep(dist,.34,.944))*.78
   const color=new T.Color(0xdae6ff).lerp(new T.Color(0xb49ca4),blend)
   let ao=1
   for(const [px,pz,r] of [[-1,1,1.5],[4,-4,3.6],[-7,-18,3.5],[-6,-2,2.08],[1.32,-1.74,.76],...obstacles,[-4,-4,1.35]]){
     ao-=.41*exp(-((px-x)**2+(pz-z)**2)/(r*r))
   }
   tints.push(color.r*ao,color.g*ao,color.b*ao)
 }
 ground.setAttribute('color',new T.Float32BufferAttribute(tints,3))
 const field=new T.Mesh(ground,new T.MeshStandardMaterial({vertexColors:true}))
 field.receiveShadow=true;scene.add(field)
 const water=streamMirror(scene)
 water.material.uniforms.daylight=daylight
 water.material.uniforms.sunset=sunset
 field.material.onBeforeCompile=paint
 lit.onBeforeCompile=paint
 const artKit={scene,group,box,soft,ball,shape,rod,V,cylinder,land,fixed,halo,bake,lantern}
 const art=winterArt(artKit)
 function pine(x,z,h){
   if(shore(x,z)<.042||clearSite(x,z)||streetDistance(x,z)<.82)return
   trunks.push([x,z,.2+h*.047])
   const p=group(fixed,x,land(x,z)-.22,z);p.scale.setScalar(h)
   shape(p,cylinder,wood,0,.23,0,.029,.51,.029)
   art.pine(p,h)
   const colors=ground.attributes.color
   for(let i=0;i<pos.count;i++){
     const rr=(pos.getX(i)-x)**2+(pos.getZ(i)-z)**2
     if(rr>h*h*.25)continue
     const a=1-.57*exp(-rr/(h*h*.035))-.24*exp(-rr/.064)
     colors.setXYZ(i,colors.getX(i)*a,colors.getY(i)*a,colors.getZ(i)*(.13+.87*a))
   }
 }
 for(let i=0;i<107;i++){
   const x=rng()*40-20,z=-rng()*23-4
   if((abs(x)>7.8||z<-10)&&!(x<-3&&x>-11&&z>-21)&&!(x>-4&&x<2&&z>-16))pine(x,z,2+rng()*5)
 }
 for(const [x,z,h] of [[-6,-2,4.9],[-4,-4,4.84],[-7,-7,4],[-8,3,5],[7,3,5],[-5,6,4],[5,7,4],[-12,-12,5],[-2,-9,3],[.3,-10,4.8]])pine(x,z,h)
 function lantern(x,y,z){
   box(fixed,wood,x,y+.25,z,.12,.55,.12)
   box(fixed,cream,x,y+.65,z,.26,.36,.26,true)
   soft(fixed,wood,x,y+.86,z,.41,.12,.41)
   ball(fixed,snow,x,y+.95,z,.21,.091,.21)
   for(const i of [-1,1])box(fixed,wood,x+i*.125,y+.65,z+.13,.03,.38,.03)
   for(const s of [-1,1])box(fixed,0x4d3442,x+s*.125,y+.65,z-.13,.034,.38,.034)
   for(const a of [.45,.79])box(fixed,gold,x,y+a,z,.31,.036,.31)
   soft(fixed,0x382336,x,y+.4,z,.348,.079,.348)
   soft(fixed,0x503541,x,y+.1,z,.19,.21,.19)
   halo(x,y+.65,z+.19,2.38,0xff9838,.84)
 }
 const bridgeY=z=>.08+.49*(1-((z-1)/2.6)**2)
 for(let i=0;i<21;i++){
   const z=-1.5+i*.25
   box(fixed,wood,-1,bridgeY(z)-.07,z,2.52,.14,.24).rotation.x=.145*(z-1)
 }
 for(const x of [-2.24,.24]){
   for(let i=0;i<=6;i++){
     const z=-1.58+.86*i,y=bridgeY(z)
     soft(fixed,wood,x,y+.38,z,.15,.98,.15)
     if(i<6){
       for(const dy of [.76,.86])rod(fixed,dy>.8?snow:wood,V(x,y+dy,z),V(x,bridgeY(z+.86)+dy,z+.86),.084)
     }
     if(i===0||i===6)lantern(x,y+.48,z)
   }
 }
 lamp(-9,2.29,-2.96,8);lamp(-2.2,1.5,4,7);lamp(.25,1.55,-1.35,3)
 // Observatory and the winding line of lamps leading uphill
 const tower=group(fixed,-7,3.5,-18)
 shape(tower,cylinder,wood,0,-.48,0,2.51,1.4,2.51)
 soft(tower,0x154256,0,.67,2.46,1.18,1.75,.19)
 ball(tower,gold,.34,.68,2.6,.08,.08,.08)
 halo(-7,5.21,-15.35,2.2)
 lamp(-7,5,-14.71,9)
 shape(tower,cylinder,wood,0,1,0,2.5,2.5,2.5)
 shape(tower,cylinder,cream,0,1.79,0,2.54,.53,2.54,true)
 for(let i=0;i<22;i++)box(tower,wood,2.55*cos(i*.286),1.8,2.55*sin(i*.286),.15,.6,.15)
 ball(tower,0x279291,0,2.25,0,2.55,2.36,2.55)
 for(const y of [1.42,2.15])shape(tower,cylinder,gold,0,y,0,2.72,.15,2.72)
 for(let i=0;i<9;i++){
   const z=-4-i*1.45,x=-.6-.36*i+.78*sin(i*.6)
   lantern(x,land(x,z),z)
 }

 // Timber post office with a pitched snow roof and arched windows.
 const house=group(fixed,4,.03,-4.6)
 box(house,green,0,1.41,0,5.9,3.22,4.2)
 for(let i=-14;i<=14;i++){
   const h=5.26-abs(i)*.155
   box(house,i%3===0?0x2c8980:0x24736b,i*.205,h/2,2.1,.207,h,.13)
 }
 for(const sign of [-1,1]){
   const roof=group(house,sign*1.68,4.18,0)
   roof.rotation.z=-sign*.65
   soft(roof,wood,0,0,0,4.62,.41,5.72)
   soft(roof,snow,0,.3,0,4.66,.48,5.79)
   for(let i=0;i<17;i++)ball(roof,snow,i*.266-2.13,.38,2.78,.37,.115+rng()*.105,.241)
   const x=sign*1.89
   for(let i=0;i<7;i++){
     const size=.021+.035*Math.abs(sin(i*18))
     const icicle=new T.ConeGeometry(size,.21+.14*Math.cos(i*3),6)
     shape(roof,icicle,0xbad9f1,i*.683-2,-.02,2.87,1,-1,1)
   }
   soft(house,wood,x,1.49,2.22,1.53,1.97,.2)
   ball(house,wood,x,2.39,2.22,.76,.76,.12)
   for(const i of [-.9,.9])box(house,wood,x+i*.31,1.57,2.45,.043,1.59,.09)
   for(const y of [1.51,2.35])box(house,wood,x,y,2.45,1.25,.067,.09)
   soft(house,snow,x,.72,2.49,1.55,.15,.41)
   halo(4+x,1.8,-2.04,3.7,0xff992b,.44)
   box(house,wood,sign*2.87,1.46,2.25,.23,3.05,.25)
 }
 box(house,wood,2.15,4.47,-.4,.82,2.89,.88)
 soft(house,snow,2.15,5.95,-.4,1.09,.24,1.2)
 soft(house,wood,0,1.27,2.26,1.85,2.8,.24)
 soft(house,0xbd2632,0,1.27,2.43,1.55,2.61,.14)
 ball(house,gold,.53,1.1,2.57,.1,.1,.1)
 ball(house,green,0,1.8,2.56,.49,.49,.08)
 ball(house,wine,0,1.8,2.64,.27,.27,.04)
 for(let i=0;i<12;i++)ball(house,i%2?gold:0xd92b24,.38*sin(i*.524),1.8+.38*cos(i*.524),2.66,.06,.06,.06)
 function envelope(p,x,y,z){
   soft(p,cream,x,y,z,1.17,.77,.1,true)
   for(const s of [-1,1])rod(p,wood,V(x+s*.56,y+.34,z+.066),V(x,y-.05,z+.066),.025)
   ball(p,wine,x,y-.05,z+.08,.106,.106,.045)
 }
 const disposeHouse=letterHouse(house,artKit)
 halo(4,3.65,-2.04,2.7,0xffac55,.13)
 lamp(3.8,1.5,-.48,5,6)
 const mail=group(fixed,1.32,.08,-1.74)
 soft(mail,wood,0,.61,0,.19,1.37,.19)
 soft(mail,wine,0,1.35,0,.88,.84,.85)
 soft(mail,snow,0,1.81,0,.95,.21,.96)
 box(mail,0x351716,0,1.39,.43,.74,.26,.04)
 const letter=group(scene,1.32,1.48,-1.15)
 envelope(letter,0,0,0);letter.scale.setScalar(.57);letter.rotation.x=-.48;bake(letter)
 const beacon=halo(1.32,1.55,-.93,2.1,0xffbf45)
 lamp(1.4,1.6,-.74,2.3)
 for(const [x,z] of [[-3.62,3.86],[3.5,4.3],[-3.16,-2.4]]){
   for(let i=0;i<13;i++){
     const a=i*2.4
     const h=rng(),b=rng()
     if(z>4)continue
     const leaf=ball(fixed,green,x+.31*cos(a),.093+h*.19,z+.24*sin(a),.075,.39,.067)
     leaf.rotation.z=1.1*cos(a);leaf.rotation.x=.8*sin(a)
     ball(fixed,0xd72538,x+.24*cos(a),.29+b*.18,z+.19*sin(a),.051,.053,.052)
   }
 }
 for(let i=0;i<85;i++){
   const x=rng()*20-10,z=stream(x)+(rng()<.5?-1:1)*(1.71+rng()*.43)
   if(abs(x+1)>1.55){
     const w=.58+rng()*.53,h=.22+rng()*.21
     if(z>stream(x)||x< -9.6||x>8.06)ball(fixed,snow,x,land(x,z)-.168,z,w,h,.56)
   }
 }
 for(let j=0;j<35;j++){
   const x=rng()*27-13.5,z=5+rng()*8
   if(abs(x)>5.4)pine(x,z,2+rng()*3.7)
 }
 skyline(artKit,house,tower);art.facade(house);art.dome(tower);art.bridge()
 riverwalk(artKit,art)
 // Rowans grow outside the walkable banks. The main limbs carry snow on the upper surface.
 for(const [x,z,mirror] of [[-4.92,3.84,1],[7.97,-1.07,-1],[-8.31,-2.15,1],[4.8,3.59,-1]]){
   const tree=group(fixed,x,land(x,z)-.36,z)
   tree.rotation.y=.19*mirror
   const rand=createRng(Math.round((x+11)*112))
   const limb=(a,angle,len,r,depth)=>{
     const b=a.clone().add(V(mirror*cos(angle)*len,sin(angle)*len,(rand()-.5)*len*.62))
     rod(tree,depth<2?0x553031:0x442738,a,b,r)
     if(abs(cos(angle))>.45&&depth>0){
       const up=V(0,r*.85,0)
       rod(tree,snow,a.clone().lerp(b,.18).add(up),b.clone().add(up),r*.57)
     }
     if(depth){
       limb(b,angle-.37-rand()*.29,len*.71,r*.68,depth-1)
       limb(b,angle+.29+rand()*.45,len*.75,r*.66,depth-1)
     }else{
       for(let i=0;i<5;i++)ball(tree,i%2?0xda4422:0xae2421,b.x+rand()*.18-.09,b.y-rand()*.16,b.z+rand()*.12,.045,.055,.046)
     }
   }
   limb(V(0,0,0),1.49,1.07,.108,4)
 }
 const townTick=buildDistricts(artKit,art)
 let lightsOn=0
 bake(fixed)
 // Clear the sight line through nearby roofs and foliage, keeping their shadows.
 const eyeTarget=V()
 const painted=new Map()
 for(const mesh of fixed.children){
   const source=mesh.material
   if(painted.has(source)){mesh.material=painted.get(source);continue}
   const mat=mesh.material=source.clone()
   painted.set(source,mat)
   mat.onBeforeCompile=shader=>{
     if(mat.isMeshStandardMaterial)paint(shader)
     shader.uniforms.traveller={value:eyeTarget}
     shader.vertexShader='varying vec3 relativeEye; uniform vec3 traveller;\n'+shader.vertexShader.replace(
       '#include <project_vertex>',
       `#include <project_vertex>
       vec3 goal=(viewMatrix*vec4(traveller,1.)).xyz;
       relativeEye=vec3(mvPosition.xy-goal.xy*(mvPosition.z/goal.z),mvPosition.z-goal.z);`)
     shader.fragmentShader='varying vec3 relativeEye;\n'+shader.fragmentShader.replace(
       '#include <clipping_planes_fragment>',
       `#include <clipping_planes_fragment>
       float radius=length(relativeEye.xy*vec2(1.,.78));
       float cut=(1.-smoothstep(.86,1.64,radius))*smoothstep(.02,.36,relativeEye.z);
       if(cut>fract(52.982*fract(dot(gl_FragCoord.xy,vec2(.06711,.00584)))))discard;`)
   }
 }
 const player=group(scene,-1,0,5.95), body=group(player)
 for(const s of [-1,1]){
   const leg=group(player,s*.128,.39,0)
   soft(leg,0x302945,0,-.15,0,.2,.29,.2)
   soft(leg,wood,0,-.29,-.053,.217,.21,.318);bake(leg)
   ball(body,0xf08e22,s*.32,.68,0,.122,.24,.123)
   ball(body,wine,s*.32,.48,-.026,.103,.11,.11)
 }
 shape(body,new T.CylinderGeometry(.221,.344,.58,20),0xfa9d29,0,.65,0,1,1,1)
 ball(body,0xe3a276,0,1.144,0,.337,.32,.32)
 for(const s of [-1,1]){
   ball(body,0x271833,s*.122,1.125,-.297,.03,.042,.029)
   ball(body,cream,s*.329,1.166,0,.1,.133,.13)
 }
 ball(body,wine,0,.954,0,.366,.119,.35)
 ball(body,wine,0,1.361,0,.37,.3,.367)
 for(let i=0;i<30;i++)ball(body,0xd73549,.354*sin(i*.21),1.312,.354*cos(i*.21),.047,.087,.047)
 ball(body,cream,0,1.699,0,.112,.119,.113)
 soft(body,wood,0,.66,.306,.411,.36,.174)
 soft(body,0xb76630,0,.726,.376,.423,.182,.083)
 box(body,gold,0,.663,.422,.085,.085,.048)
 bake(body)
 const scarf=group(player,-.23,.97,.23)
 soft(scarf,wine,-.24,0,.12,.62,.13,.11).rotation.y=.4;bake(scarf)
 function pose(actor,time,dt,dx,dz,moving,cycle,air=0){
   const [coat,left,right,wrap]=actor.children
   if(moving){
     const turn=Math.atan2(-dx,-dz)-actor.rotation.y
     actor.rotation.y+=Math.atan2(sin(turn),cos(turn))*min(1,dt*14)
   }
   const bounce=moving&&!reduced?.042*abs(sin(cycle)):0
   coat.position.y=.017*sin(time*3)+bounce
   const swing=air?.34:moving?sin(cycle)*.61:0
   left.rotation.x+=(swing-left.rotation.x)*min(1,dt*18)
   right.rotation.x=-left.rotation.x
   wrap.position.y=.97+coat.position.y
   wrap.rotation.z=.39+.17*sin(time*3.2)+(moving?.21:0)
 }
 const shadow=new T.Mesh(new T.PlaneGeometry(1.66,1.18),new T.MeshBasicMaterial({map:haze,color:0x1d244f,transparent:true,opacity:.82,depthWrite:false}))
 shadow.rotation.x=-PI/2;scene.add(shadow)
 const footprints=[]
 for(let i=0;i<32;i++){
   const f=new T.Mesh(new T.CircleGeometry(.1,10),new T.MeshBasicMaterial({color:0x475e89,transparent:true,opacity:.43}))
   f.rotation.x=-PI/2;f.visible=false;scene.add(f);footprints.push(f)
 }
 const flakes=[]
 for(let i=0;i<930;i++)flakes.push(rng()*29-14,rng()*16,rng()*29-18)
 const flurry=points(flakes,.029,0xfff9f1)
 const smoke=Array.from({length:6},()=>halo(6,6,-5,1,0xb3bfea,.24))
 // Canvas only. The UI and the annual cards keep the native screen resolution.
 let redraw=true
 function resize(){
   const {clientWidth:w,clientHeight:h}=canvas
   if(!w||!h)return
   const ratio=min(devicePixelRatio,1.6,Math.sqrt(2600000/(w*h)))
   renderer.setDrawingBufferSize(w,h,ratio)
   redraw=true
   camera.aspect=w/h;camera.fov=w<h?61:48;camera.updateProjectionMatrix()
 }
 resize()
 const keys=new Set(),events=new AbortController()
 const listen=(obj,name,fn)=>obj.addEventListener(name,fn,{signal:events.signal})
 const kit={scene,group,bake,box,soft,ball,rod,halo,land,haze}
 const train=createRailway(kit)
 const lamps=scene.children.filter(o=>o.isPointLight).map(l=>[l,l.intensity])
 const nightColor=new T.Color(0xb3cfff),noonColor=new T.Color(0xfff5cf),amberColor=new T.Color(0xffb77a)
 const nightFog=scene.fog.color.clone(),noonFog=new T.Color(0xb4ddf5),amberFog=new T.Color(0xf1ac86)
 let cycle=0,lightMode='auto',riding=false,rideTime=0
 function illuminate(dt){
   if(lightMode==='auto'&&!reduced)cycle=(cycle+dt/120)%1
   const solar=-cos(cycle*2*PI)
   const day=lightMode==='auto'?T.MathUtils.smoothstep(solar,-.12,.55):Number(lightMode==='day')
   const duskAmount=lightMode==='auto'?1-T.MathUtils.smoothstep(Math.abs(solar),.04,.55):Number(lightMode==='dusk')
   const weight=reduced?1:1-exp(-dt*2.5)
   daylight.value+=(day-daylight.value)*weight
   sunset.value+=(duskAmount-sunset.value)*weight
   const d=daylight.value,h=sunset.value
   bright.color.setRGB(1,.77+.18*d,.64+.25*d)
   scene.fog.color.copy(nightFog).lerp(noonFog,d).lerp(amberFog,h)
   moon.color.copy(nightColor).lerp(noonColor,d).lerp(amberColor,h)
   moon.intensity=2+d*.94
   dusk.intensity=1.02+d*.64
   nightStars.material.opacity=.85*(1-d)*(1-h)
   for(const [l,power] of lamps)l.intensity=power*(1-.86*d)
 }
 const orbit={yaw:0,pitch:0,manual:false}
 function autoRail(){
   orbit.manual=false
   onOrbit(false)
 }
 function ride(active){
   if(inside||paused)return
   autoRail()
   orbit.yaw=camera.aspect<1?1.04:.54
   orbit.pitch=.33
   canvas.style.cursor='grab'
   riding=active;keys.clear();route=[];arrival=null;drag=null
   player.visible=shadow.visible=!active
   changeRoom(active?'rail':null)
   if(!reduced)canvas.animate([{opacity:.16},{opacity:1}],{duration:530})
   canvas.focus({preventScroll:true})
 }
 const paths=createPaths(trunks)
 let route=[],paused=false,arrival=null,yaw=0,pitch=0,jump=0,velocity=0
 const posP=player.position
 const destinations={mail:[.5,-1.98],...Object.fromEntries(Object.entries(places).map(([key,p])=>[key,p.to]))}
 const rooms={}
 let inside=null
 function enter(key){
   keys.clear();route=[];arrival=null;drag=null;notify(null)
   jump=velocity=0
   if(key&&!rooms[key])rooms[key]=buildRoom(key,{box,ball,soft,group,rod,bake,envelope,V,player,haze,pose})
   rooms[key]?.setReady(lightsOn===4)
   inside=key
   changeRoom(key)
   if(!reduced)canvas.animate([{opacity:.15},{opacity:1}],{duration:480,easing:'ease-out'})
   canvas.focus({preventScroll:true})
 }
 function roomAction(key){
   if(key==='mail')letter.visible=beacon.visible=false
   paused=true;keys.clear();read(key)
 }
 const distanceTo=key=>Math.hypot(posP.x-destinations[key][0],posP.z-destinations[key][1])
 function interact(key){
   if(key==='office'||key==='tower'){
     return enter(key)
   }
   route=[];arrival=null;paused=true;keys.clear();notify(null)
   if(key==='mail')letter.visible=beacon.visible=false
   read(key)
 }
 function go(point,key=null){
   route=paths.path([posP.x,posP.z],point)
   arrival=route.length?key:null;notify(arrival)
 }
 function visit(key='mail'){
   if(paused)return
   if(riding)return
   if(inside)return roomAction(key)
   if(distanceTo(key)<1.25)return interact(key)
   yaw=Math.atan2(sin(yaw),cos(yaw))
   go(destinations[key],key)
 }
 listen(window,'resize',resize)
 listen(window,'keydown',e=>{
   if(paused)return
   if(e.code==='KeyM'&&!inside&&!riding&&!e.repeat){read('map');return}
   if(riding){if(e.code==='Escape'){e.preventDefault();ride(false)};return}
   if(inside&&e.code==='Escape'){e.preventDefault();enter(null);return}
   if(e.code==='KeyE'&&!e.repeat){
     if(inside)return roomAction(inside==='tower'?'sky':'mail')
     const nearest=Object.keys(destinations).sort((a,b)=>distanceTo(a)-distanceTo(b))[0]
     return visit(distanceTo(nearest)<2.7?nearest:'office')
   }
   if(e.code==='Space'&&!e.repeat&&jump===0&&e.target.tagName!=='BUTTON'){
     e.preventDefault();velocity=4.1
   }
   if(/^(Arrow|Key[WASD])/.test(e.code)){
     if(e.code.startsWith('Arrow'))e.preventDefault()
     if(route.length||arrival){route=[];arrival=null;notify(null)}
   }
   keys.add(e.code)
 })
 listen(window,'keyup',e=>keys.delete(e.code))
 listen(window,'blur',()=>keys.clear())
 const ray=new T.Raycaster()
 const targets=[
   ...Object.entries(places).map(([key,p])=>[key,new T.Sphere(V(...p.at),p.r)]),
   ['mail',new T.Sphere(V(1.32,1.37,-1.74),.76)],

 ]
 function aim(e){
   const pointer=new T.Vector2(e.clientX/canvas.clientWidth*2-1,1-e.clientY/canvas.clientHeight*2)
   if(inside)return rooms[inside].aim(pointer,camera)
   ray.setFromCamera(pointer,camera)
   return targets.filter(([,sphere])=>ray.ray.intersectsSphere(sphere))
     .sort((a,b)=>a[1].center.distanceTo(camera.position)-b[1].center.distanceTo(camera.position))[0]?.[0]
 }
 let drag=null
 listen(canvas,'pointerdown',e=>{
   if(paused)return
   if(drag||!e.isPrimary||e.button!==0)return
   canvas.setPointerCapture(e.pointerId)
   drag={id:e.pointerId,x:e.clientX,y:e.clientY,yaw,pitch,moved:false}
 })
 listen(canvas,'pointermove',e=>{
   if(!drag){canvas.style.cursor=!riding&&aim(e)?'pointer':'grab';return}
   if(e.pointerId!==drag.id)return
   const dx=e.clientX-drag.x,dy=e.clientY-drag.y
   if(Math.hypot(dx,dy)>5)drag.moved=true
   if(!drag.moved||inside)return
   canvas.style.cursor='grabbing'
   if(riding){
     if(!drag.orbit){
       drag.orbit={...orbit}
       if(!orbit.manual){orbit.manual=true;onOrbit(true)}
     }
     orbit.yaw=drag.orbit.yaw-dx*Math.min(.012,6.28/canvas.clientWidth)
     orbit.pitch=T.MathUtils.clamp(drag.orbit.pitch+dy*2.4/canvas.clientHeight,.06,1.32)
     return
   }
   yaw=drag.yaw-dx*.007
   pitch=T.MathUtils.clamp(drag.pitch+dy*.004,-.08,.85)
 })
 for(const event of ['pointercancel','lostpointercapture'])listen(canvas,event,e=>{
   if(drag?.id===e.pointerId){drag=null;canvas.style.cursor='grab'}
 })
 listen(canvas,'pointerup',e=>{
   if(drag?.id!==e.pointerId)return
   const tap=!drag.moved
   drag=null
   canvas.style.cursor='grab'
   if(paused||riding||!tap)return
   const key=aim(e)
   if(inside)return key?roomAction(key):rooms[inside].walk()
   if(key)return visit(key)
   const hit=ray.intersectObject(field)[0]
   if(!hit)return
   const {x,z}=hit.point
   if(x>.8&&x<7.15&&z< -2&&z> -6.97)return visit('office')
   go([x,z])
 })
 const clock=new T.Clock()
 let phase=0,t=0,track=0,step=0,followY=null
 const clamp=T.MathUtils.clamp
 const pressed=(a,b)=>Number(keys.has(a)||keys.has(b))
 function frame(){
   if((paused&&!redraw)||document.hidden)return
   redraw=false
   const dt=min(clock.getDelta(),.05)
   if(!reduced)t+=dt
   if(!reduced||riding)rideTime+=dt
   if(!inside){
     illuminate(dt)
     train.tick(rideTime);townTick(t)

   }
   let dx=pressed('ArrowRight','KeyD')-pressed('ArrowLeft','KeyA')
   let dz=pressed('ArrowDown','KeyS')-pressed('ArrowUp','KeyW')
   if(inside){
     const room=rooms[inside]
     room.frame(t,paused?0:dt,dx,dz,camera)
     renderer.render(room.scene,camera)
     return
   }
   const localX=dx
   dx=dx*cos(yaw)+dz*sin(yaw)
   dz=dz*cos(yaw)-localX*sin(yaw)
   const pace=arrival||keys.has('ShiftLeft')||keys.has('ShiftRight')?5.6:3.45
   let amount=pace*dt
   // Consume reached waypoints before walking, avoiding a stationary frame at each bend.
   if(!paused&&route.length){
     while(route.length&&Math.hypot(route[0][0]-posP.x,route[0][1]-posP.z)<.001)route.shift()
     if(route.length){
       dx=route[0][0]-posP.x;dz=route[0][1]-posP.z
       amount=min(Math.hypot(dx,dz),amount)
     }else if(arrival){
       if(distanceTo(arrival)<1.25){pitch=.05;interact(arrival)}
       else {arrival=null;notify(null)}
     }
   }
   const len=Math.hypot(dx,dz)
   let stride=0
   if(len&&!paused){
     let x=posP.x,z=posP.z
     const steps=Math.ceil(amount/.055)
     for(let k=0;k<steps;k++){
       const nx=x+dx/len*amount/steps,nz=z+dz/len*amount/steps
       if(paths.clear(nx,nz)){x=nx;z=nz}
       else if(paths.clear(nx,z))x=nx
       else if(paths.clear(x,nz))z=nz
     }
     const delta=Math.hypot(x-posP.x,z-posP.z)
     if(!delta){route=[];arrival=null;notify(null)}
     stride=delta;track+=delta;phase+=delta*5
     posP.x=x;posP.z=z
   }
   const onBridge=onDeck(posP.x,posP.z)
   posP.y=onBridge?bridgeY(posP.z):land(posP.x,posP.z)
   // Smooth hills and bridge seams for the camera only, without delaying player input.
   followY=followY===null||reduced?posP.y:followY+(posP.y-followY)*(1-exp(-dt*12))
   const baseY=followY
   if(!paused){
     velocity-=dt*10
     jump=max(0,jump+dt*velocity)
     if(!jump)velocity=0
   }
   shadow.position.copy(posP);shadow.position.y+=.032
   shadow.rotation.x=-PI/2+(onBridge?.145*(posP.z-1):0)
   if(track>.39&&!onBridge&&jump===0){
     const slope=(land(posP.x,posP.z+.1)-land(posP.x,posP.z-.1))*5
     const f=footprints[step++%footprints.length];f.visible=true
     f.position.copy(posP);f.position.x+=step%2?.11:-.11;f.position.y=land(f.position.x,f.position.z)+.019
     f.rotation.x=-PI/2-Math.atan(slope);track=0
   }
   posP.y+=jump
   pose(player,t,dt,dx,dz,stride,phase,jump)
   letter.position.y=1.48+.07*sin(t*2.6)
   beacon.material.opacity=.58+.23*sin(t*2.6)
   smoke.forEach((s,i)=>{
     const k=(t*.19+i/6)%1
     s.position.set(6.2+1.5*k+.13*sin(k*11),6+2.6*k,-5)
     s.scale.setScalar(1+2*k);s.material.opacity=(1-k)*.34
   })
   sky.material.uniforms.t.value=water.material.uniforms.t.value=t
   flurry.position.x=.44*sin(t*.6)
   const a=flurry.geometry.attributes.position
   if(!reduced)for(let i=0;i<a.count;i++)a.setY(i,(a.getY(i)-dt*(.39+i%7*.07)+16)%16)
   if(!reduced)a.needsUpdate=true
   const narrow=camera.aspect<1
   const focus=clamp((6-posP.z)/7,0,1)
   const offset=(1-focus)*(narrow?.1:.52)
   const span=(narrow?8.05:8.11)*cos(pitch)
   const cx=posP.x+offset*cos(yaw),cz=posP.z-offset*sin(yaw)
   const camY=baseY+3.03+1.12*focus+7*sin(pitch)
   camera.position.set(cx+span*sin(yaw),camY,cz+span*cos(yaw))
   camera.lookAt(cx-8*sin(yaw),baseY+2.02-2.24*focus-7*sin(pitch),cz-8*cos(yaw))
   if(arrival&&!riding&&!inside){
     const angle=1-exp(-dt*5)
     yaw*=1-angle
     pitch+=(.35-pitch)*angle
   }
   if(riding){
     if(!orbit.manual){
       const target=(camera.aspect<1?1.04:.54)+(reduced?0:.25*sin(rideTime*.24))
       const diff=target-orbit.yaw
       const ease=reduced?1:1-exp(-dt*5)
       orbit.yaw+=Math.atan2(sin(diff),cos(diff))*ease
       orbit.pitch+=(.33-orbit.pitch)*ease
     }
     train.follow(camera,orbit.yaw,orbit.pitch)
     eyeTarget.set(0,-100,0)
   }else{
     eyeTarget.copy(posP);eyeTarget.y+=.88
   }
   sky.position.copy(camera.position)
   scene.fog.density=riding?.017:.029
   renderer.render(scene,camera)
 }
 renderer.setAnimationLoop(frame)
 return {
   visit,ride,autoRail,progress(n){lightsOn=n;rooms.office?.setReady(n===4)},
   position:()=>[posP.x,posP.z],
   pause(){paused=true;redraw=true;keys.clear();route=[];arrival=null;notify(null)},
   light(mode){lightMode=mode},
   exit:()=>riding?ride(false):enter(null),
   resume(){clock.getDelta();paused=false},
   dispose(){
     Object.values(rooms).forEach(room=>room.dispose())

     events.abort();renderer.setAnimationLoop(null)
     scene.traverse(o=>{o.geometry?.dispose();o.material?.dispose();o.shadow?.dispose()})
     disposeHouse();water.dispose();haze.dispose();renderer.dispose()
   }
 }
}
