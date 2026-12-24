import * as T from 'three'
import {createRng} from './widgets/planet/data/prng.js'

// Keep the outdoor controller and its exact position alive while inside.
export function buildRoom(kind,kit) {
  const {box,ball,soft,group,rod,bake,envelope,V,player,haze,pose}=kit
  const sky=kind==='tower'
  const scene=new T.Scene()
  scene.background=new T.Color(sky?0x091632:0x342027)
  const geometry=group(scene), rand=createRng(sky?121:512)
  const wood=0x653833,oak=0xa05e36,brass=0xe2a253,ink=0x222538,ivory=0xffde94
  const {cos,sin,PI,min,max,hypot}=Math
  const light=(x,y,z,color,intensity,dist)=>{
    const lamp=new T.PointLight(color,intensity,dist)
    lamp.position.set(x,y,z);scene.add(lamp);return lamp
  }
  scene.add(new T.HemisphereLight(sky?0xd2e1ff:0xffefd5,0x996565,1.12))
  const key=light(-1,5,2,sky?0xb0ceff:0xffcf8a,34,15)
  key.castShadow=true;key.shadow.mapSize.set(1024,1024);key.shadow.normalBias=.025
  light(3,2.8,-1,0x81baff,10,7)
  for(let i=-10;i<=10;i++){
    box(geometry,sky?0x354256:[wood,oak,0x875135][(i+10)%3],i*.49,-.08,2,.482,.16,13)
    box(geometry,sky?0x223354:0x245353,i*.49,4.3,-3.8,.48,9,.25)
    box(geometry,wood,i*.49,.43,-3.62,.48,.92,.16)
  }
  for(const side of [-1,1]){
    box(geometry,sky?0x162540:0x524042,side*5,4.3,2,.22,9,13)
    for(let z=-3.5;z<5;z+=2)box(geometry,wood,side*4.8,2.7,z,.32,5.6,.33)
    box(geometry,wood,side*4.8,.22,0,.35,.44,9)
    box(geometry,wood,side*4.8,4.4,0,.4,.42,9)
  }
  for(const y of [.14,1,4.7])box(geometry,oak,0,y,-3.5,10,.17,.26)
  // Timber rafters and a sagging strand of brass fairy lights.
  for(const y of [5.25,6.85,8.45])box(geometry,wood,0,y,-3.32,10,.23,.44)
  for(const side of [-1,1])rod(geometry,oak,V(0,6.7,-3.04),V(side*4.9,4.38,-3.04),.105)
  let previous
  for(let i=0;i<=32;i++){
    const x=(i-16)*.3,y=4.86+.49*cos(1.24*x)
    const point=V(x,y,-1.86)
    if(previous)rod(geometry,ink,previous,point,.018)
    if(i%2===0){
      rod(geometry,brass,point,V(x,y-.11,-1.86),.028)
      ball(geometry,sky?0xc6edff:0xffdc86,x,y-.16,-1.86,.063,.083,.063,true)
    }
    previous=point
  }
  // Braided rug with a compass rose.
  for(const [r,y,c] of [[3,.01,ink],[2.92,.022,brass],[2.81,.035,sky?0x17466c:0x942e36],[2.58,.05,0x51263a],[2.48,.066,sky?0x154865:0xa53e37]]){
    ball(geometry,c,0,y,.56,r,.012,r*.68)
  }
  for(let i=0;i<16;i++){
    const a=i*PI/8
    const diamond=box(geometry,brass,2.24*sin(a),.086,.56+1.49*cos(a),.15,.012,.15)
    diamond.rotation.y=PI/4+a
  }
  function windowPane(x,w){
    soft(geometry,oak,x,2.85,-3.4,w+.36,3.36,.29)
    box(geometry,0x112959,x,2.85,-3.22,w,3.04,.1,true)
    for(let i=0;i<75;i++){
      const r=.008+rand()*.017
      ball(geometry,0xbcdfff,x+(rand()-.5)*w,1.42+rand()*2.9,-3.13,r,r,.01,true)
    }
    ball(geometry,0xffefbf,x+w*.22,3.59,-3.11,.28,.28,.025,true)
    for(let i=0;i<8;i++){
      const px=x+(rand()-.5)*(w-.53)
      for(let j=0;j<3;j++){
        const tree=new T.ConeGeometry(.31-j*.055,.69,8)
        const o=new T.Mesh(tree,new T.MeshBasicMaterial({color:i%2?0x376098:0x234779}))
        o.position.set(px,1.88+j*.24+.11*sin(i),-3.08+i*.013);o.scale.z=.06;scene.add(o)
      }
    }
    for(const dx of [-.49,0,.49])box(geometry,wood,x+w*dx,2.83,-2.94,.086,3.21,.15)
    box(geometry,wood,x,2.91,-2.96,w,.095,.14)
    soft(geometry,oak,x,1.27,-3,w+.4,.16,.55)
  }
  function shelf(x){
    box(geometry,0x362329,x,1.83,-3,2.1,3.42,.68)
    for(const dx of [-1,1])box(geometry,oak,x+dx,1.83,-2.63,.1,3.48,.72)
    for(let row=0;row<5;row++){
      const y=.37+row*.66
      box(geometry,oak,x,y,-2.6,2.14,.09,.72)
      for(let j=0;j<8;j++){
        const px=x-.81+j*.228,h=.34+rand()*.23
        box(geometry,[0x93332a,0x1f5553,0xc28650,0x404b70][Math.floor(rand()*4)],px,y+.05+h/2,-2.6,.21,h,.5)
        box(geometry,brass,px,y+.16,-2.34,.183,.024,.012)
      }
    }
    soft(geometry,oak,x,3.55,-2.85,2.3,.15,1.22)
  }
  const targets=[]
  const target=(key,x,y,z,r)=>targets.push([key,new T.Sphere(V(x,y,z),r)])
  let setReady=()=>{},animate=()=>{}
  if(!sky){
    windowPane(3,2.72)
    shelf(-3.54)
    // Brick hearth, iron grate and knitted stockings.
    box(geometry,0x803d33,-.9,2.6,-3,2.73,5.3,1)
    for(let i=0;i<14;i++)for(let j=0;j<4;j++){
      soft(geometry,[0xa45b44,0x925340,0x854337][(j+i)%3],-1.96+j*.68+(i%2)*.11,.2+i*.38,-2.47,.657,.35,.14)
    }
    soft(geometry,ink,-.9,.92,-2.29,2.11,1.79,.31)
    soft(geometry,oak,-.9,2.19,-2.33,3.12,.24,.86)
    soft(geometry,0x523937,-.9,.12,-2.03,2.89,.24,1.29)
    for(let i=0;i<3;i++)rod(geometry,wood,V(-1.68,.31+i*.11,-1.74),V(-.16,.3+i*.12,-1.99),.116)
    for(let i=0;i<7;i++)box(geometry,ink,-1.72+i*.28,.41,-1.51,.044,.49,.05)
    for(let i=0;i<20;i++){
      const a=i*PI/10
      ball(geometry,0x16503a,-.9+.61*cos(a),3.38+.61*sin(a),-2.18,.22,.22,.128)
      if(i%3===0)ball(geometry,i%2?brass:0xc82b39,-.9+.59*cos(a),3.38+.59*sin(a),-2.02,.096,.096,.08)
    }
    for(const x of [-2.06,.26]){
      soft(geometry,0xc3353e,x,1.86,-1.86,.31,.59,.15)
      soft(geometry,0xc3353e,x+.11,1.62,-1.86,.51,.23,.16)
      soft(geometry,0xffefd3,x,2.13,-1.86,.39,.16,.19)
    }
    const fire=light(-.9,.92,-1.25,0xff8026,7,5)
    const flames=[]
    for(let i=0;i<13;i++){
      const f=group(scene,-1.57+i*.11,.48,-1.91+rand()*.21)
      ball(f,i%2?0xff9625:0xffdf66,0,.34,0,.136,.41,.12,true);bake(f);flames.push(f)
    }
    const glow=new T.Sprite(new T.SpriteMaterial({map:haze,color:0xff772e,blending:T.AdditiveBlending,depthWrite:false}))
    glow.scale.setScalar(3.5);glow.position.set(-.9,.92,-1.43);scene.add(glow)
    const table=group(geometry,2.52,.07,-1.34)
    for(const x of [-1,1])for(const z of [-.46,.46])box(table,0x61372a,x,.52,z,.13,1,.13)
    soft(table,0x915035,0,1.05,0,2.44,.17,1.29)
    for(let i=0;i<4;i++)box(table,i%2?0x26434a:0x87322a,.81,1.18+i*.085,-.15,.49,.08,.55)
    const surprise=group(scene,2.52,1.24,-1.34)
    soft(surprise,0xffebbe,0,.02,.16,.83,.05,.54)
    ball(surprise,0xb42321,0,.06,.16,.092,.036,.092)
    box(surprise,0x9d1927,-.78,0,0,.64,.08,1.36)
    box(surprise,0xa32228,-.78,-.44,.66,.64,.94,.07)
    ball(surprise,0xffefd0,-.78,.11,0,.43,.12,.35)
    ball(surprise,0xc1292b,-.78,.24,0,.36,.24,.29)
    for(const x of [-.94,-.62])ball(surprise,0x651625,x,.41,.09,.076,.047,.069)
    ball(surprise,0xfff0ca,-1.13,.29,.06,.119,.119,.119)
    bake(surprise)
    surprise.visible=false
    setReady=value=>{surprise.visible=value}
    target('mail',2.52,1.31,-1.34,1.02)
    const letter=group(geometry,-3.46,1.4,-2.06)
    envelope(letter,0,0,0)
    target('mail',-3.46,1.4,-2.06,.76)
    animate=(t)=>{
      fire.intensity=7+sin(t*8)+.48*cos(t*13)
      flames.forEach((f,i)=>{f.scale.y=.81+.26*sin(7*t+i)+.15*cos(t*3+i);f.rotation.z=.21*sin(5*t+i)})
    }
  }else{
    windowPane(0,5.16)
    shelf(-3.83);shelf(3.83)
    for(let i=0;i<13;i++){
      const a=i*PI/12
      ball(geometry,ivory,3.05*cos(a),1.54+3.1*sin(a),-2.67,.055,.055,.055,true)
    }
    const scope=group(scene,.21,2.41,-1.38)
    for(let i=0;i<3;i++){
      const a=i*PI*2/3
      rod(geometry,oak,V(.21,2.29,-1.38),V(.21+1.14*cos(a),.06,-1.38+1.09*sin(a)),.095)
    }
    ball(geometry,brass,.21,2.21,-1.38,.28,.28,.28)
    const axis=V(.83,.43,-.38).normalize()
    const tube=(a,b,r,c)=>rod(scope,c,axis.clone().multiplyScalar(a),axis.clone().multiplyScalar(b),r)
    tube(-1.69,-1.07,.132,brass);tube(-1.78,-1.62,.19,ink);tube(-1.13,1.98,.343,0x26727d)
    for(const k of [-1.17,-.36,.3,1.48,1.86])tube(k,k+.132,.379,brass)
    tube(1.98,2.21,.447,brass);tube(2.21,2.24,.392,0x487fb2)
    bake(scope)
    light(1,3,.25,0xffbd6e,12,6)
    target('sky',0,2.48,-1.34,1.82)
    animate=t=>scope.rotation.y=.15*sin(t*.58)
  }
  for(const sign of [-1,1]){
    const parcel=group(geometry,sign*3.88,0,-1.77)
    for(let i=0;i<2;i++){
      const h=.49-i*.14,w=.74-i*.23,y=i?.68:.25
      soft(parcel,i?0x236456:0x982b36,0,y,0,w,h,w)
      box(parcel,brass,0,y,0,.085,h+.02,w+.02)
      box(parcel,brass,0,y,0,w+.02,h+.02,.08)
    }
  }
  for(const x of [-3.93,-3.62,3.53,3.82]){
    const h=.16+rand()*.23
    soft(geometry,0xffd895,x,3.6+h*.5,-2.58,.13,h,.13)
    ball(geometry,0xffaf44,x,3.69+h,-2.58,.04,.091,.04,true)
  }
  for(const x of [-3.7,3.7])light(x,4,-2.14,0xffb448,3.5,3.25)
  bake(geometry)
  const traveller=player.clone(true);scene.add(traveller)
  const contact=new T.Mesh(new T.PlaneGeometry(1.45,1.08),new T.MeshBasicMaterial({map:haze,color:0x210f1b,transparent:true,opacity:.7,depthWrite:false}))
  contact.rotation.x=-PI/2;scene.add(contact)
  traveller.position.set(0,.087,1.82);traveller.rotation.y=0
  const position=traveller.position,ray=new T.Raycaster(),plane=new T.Plane(V(0,1,0),0)
  traveller.visible=true
  let goal=null,step=0
  function aim(pointer,camera){
    ray.setFromCamera(pointer,camera)
    return targets.find(([,sphere])=>ray.ray.intersectsSphere(sphere))?.[0]
  }
  return {
    setReady,
    scene,aim,

    walk(){
      const hit=ray.ray.intersectPlane(plane,V())
      if(hit)goal=hit
    },
    frame(t,dt,dx,dz,camera){
      animate(t)
      if(dx||dz)goal=null
      if(goal){
        dx=goal.x-position.x;dz=goal.z-position.z
        if(hypot(dx,dz)<.09){goal=null;dx=dz=0}
      }
      const length=hypot(dx,dz)
      let distance=0
      if(length){
        const amount=min(dt*2.7,length)
        const oldX=position.x,oldZ=position.z
        position.x=T.MathUtils.clamp(position.x+dx/length*amount,-4.35,4.35)
        position.z=T.MathUtils.clamp(position.z+dz/length*amount,-1.85,3.62)
        const x=position.x
        if(sky&&Math.abs(x-.21)<1.15)position.z=max(position.z,-.05)
        if(!sky&&Math.abs(x+.9)<1.7)position.z=max(position.z,-1.04)
        if(!sky&&Math.abs(x-2.55)<1.44)position.z=max(position.z,-.23)
        distance=hypot(position.x-oldX,position.z-oldZ)
        if(!distance)goal=null
        step+=distance*5

      }
      contact.position.set(position.x,.098,position.z)
      pose(traveller,t,dt,dx,dz,distance,step)
      const offset=camera.aspect<1?position.x*.74:position.x*.14
      const z=camera.aspect<1?8.54:max(8.2,5.36/(camera.aspect*Math.tan(camera.fov*PI/360)))
      camera.position.set(offset,4.18,z)
      camera.lookAt(offset,camera.aspect<1?1.28:1.65,0)
    },
    dispose(){
      scene.remove(traveller)
      scene.traverse(o=>{o.geometry?.dispose();o.material?.dispose();o.shadow?.dispose()})
    }
  }
}
