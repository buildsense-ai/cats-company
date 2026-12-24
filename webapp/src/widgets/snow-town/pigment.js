import * as T from 'three'
import {Reflector} from 'three/addons/objects/Reflector.js'

// A layered pigment wash in object space, stable while orbiting the camera.
export function paint(shader){
  shader.vertexShader='varying vec3 grainP;\n'+shader.vertexShader.replace('#include <begin_vertex>',
    '#include <begin_vertex>\ngrainP=position;')
  shader.fragmentShader=`
    varying vec3 grainP;
    float seed2(vec2 p){
      vec3 v=fract(vec3(p.xyx)*vec3(.1031,.103,.0973));
      v+=dot(v,v.yzx+33.33);
      return fract((v.x+v.y)*v.z);
    }
    float wash(vec2 p){
      vec2 a=floor(p), f=fract(p);
      f=f*f*(3.-2.*f);
      return mix(mix(seed2(a),seed2(a+vec2(1,0)),f.x),mix(seed2(a+vec2(0,1)),seed2(a+vec2(1,1)),f.x),f.y);
    }
  `+shader.fragmentShader.replace('#include <color_fragment>',`
    #include <color_fragment>
    vec2 tile=grainP.xz+grainP.y*vec2(.36,1.22);
    float w=wash(tile*4.)-.5;
    float g=wash(tile*vec2(10.,54.)+w*3.)-.5;
    float speck=seed2(floor(tile*167.))-.5;
    float isWood=step(diffuseColor.g*1.29,diffuseColor.r);
    diffuseColor.rgb*=1.+(.20+.14*isWood)*w+(.084+.23*isWood)*g+.066*speck;
    diffuseColor.rgb+=vec3(.012,.009,.006)*(w+.5);
    float snow=smoothstep(.49,.75,diffuseColor.b)*smoothstep(.29,.68,diffuseColor.r);
    float flake=pow(max(0.,1.-length(fract(tile*31.)-.5)*3.3),3.)*step(.925,seed2(floor(tile*31.)));
    float ice=mix(0.,1.,snow)*(1.-smoothstep(5.,17.,length(vViewPosition)));
    diffuseColor.rgb+=ice*(vec3(.32,.38,.45)*flake+vec3(.012,.032,.064)*w);
    float fiber=wash(vec2(grainP.x+grainP.z,grainP.y)*vec2(6.,28.)+2.6*w);
    diffuseColor.rgb*=1.+isWood*.2*(fiber-.5);
  `)
}

export function streamMirror(scene){
  const ref=Reflector.ReflectorShader
  const mirror=new Reflector(new T.PlaneGeometry(190,190),{
    textureWidth:512,textureHeight:304,multisample:0,clipBias:.001,
    shader:{
      uniforms:{...ref.uniforms,t:{value:0},daylight:{value:0},sunset:{value:0}},
      vertexShader:'varying vec2 tile;\n'+ref.vertexShader.replace('vUv = textureMatrix','tile=position.xy; vUv = textureMatrix'),
      fragmentShader:`
        varying vec4 vUv;
        varying vec2 tile;
        uniform sampler2D tDiffuse;
        uniform float t, daylight, sunset;
        void main(){
          float x=tile.x,z=tile.y;
          vec2 uv=vUv.xy/vUv.w;
          float small=sin(x*7.+t*.76+sin(z*13.));
          float wave=sin(18.*z+small*1.8+t)+sin(28.*z+sin(4.*x-t));
          uv+=vec2(.0028*small,.006*wave);
          vec3 color=texture2D(tDiffuse,uv).rgb;
          vec3 base=vec3(.007,.087,.14)+vec3(.036,.16,.21)*daylight+vec3(.12,.028,.01)*sunset;
          float foam=pow(max(0.,wave*.5),12.)*.073;
          float distanceFade=smoothstep(23.,54.,length(tile));
          vec3 surface=mix(base,color,.39)+vec3(foam)+vec3(.004,.011,.016)*small;
          float glint=pow(max(0.,sin(z*52.+wave*3.)),8.)*pow(max(0.,cos(x*7.+wave+t*.53)),3.);
          float pool=exp(-abs(x-1.33)*2.)+.48*exp(-abs(x-4.)*1.75)+.6*exp(-abs(x+2.2)*3.);
          surface+=vec3(.84,.41,.116)*pool*(.14+glint)*smoothstep(-4.,-2.,z)*(1.-smoothstep(1.,2.,z));
          gl_FragColor=vec4(mix(surface,base+vec3(.055,.059,.091),distanceFade),1.);
          #include <tonemapping_fragment>
          #include <colorspace_fragment>
        }
      `
    }
  })
  mirror.rotation.x=-Math.PI/2
  mirror.position.y=-.39
  scene.add(mirror)
  return mirror
}
