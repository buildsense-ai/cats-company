import {obstacles,stationBounds} from './places.js'
// The same footprints drive manual collision, route planning and terrain edges.
export const stream = x => 1 + .32 * Math.sin(x * .9)
export const shore = (x,z) => 1 - Math.hypot(x / 17, (z + 7) / 21)
export const onDeck = (x,z) => Math.abs(x+1) <= .99 && z >= -1.63 && z <= 3.63

export function createPaths(trunks) {
  function clear(x,z) {
    if (shore(x,z) < .033) return false
    if (onDeck(x,z)) return true
    if (Math.abs(z-stream(x)) < 1.73) return false
    if (Math.abs(Math.abs(x+1)-1.24)<.25 && z>-1.72 && z<3.72) return false
    if (x>.83 && x<7.17 && z< -2 && z> -6.97) return false
    if (Math.hypot(x-1.32,z+1.74)<.58 || Math.hypot(x+7,z+18)<2.74) return false
    const [left,right,back,front]=stationBounds
    if(x>left&&x<right&&z>back&&z<front)return false
    if(obstacles.some(([tx,tz,r])=>(tx-x)**2+(tz-z)**2<r*r))return false
    return !trunks.some(([tx,tz,r]) => (tx-x)**2+(tz-z)**2<r*r)
  }

  function visible([x,z],[u,v]){
    const n=Math.ceil(Math.hypot(x-u,z-v)/.065)
    for(let i=1;i<=n;i++) if(!clear(x+(u-x)*i/n,z+(v-z)*i/n)) return false
    return true
  }

  // Quarter-metre grid. Snap unreachable clicks to the closest connected patch.
  const width=141, count=width*173
  const point=i=>[(i%width-70)/4,(Math.floor(i/width)-115)/4]
  const grid=Uint8Array.from({length:count},(_,i)=>Number(clear(...point(i))))
  function path(start,goal){
    if(visible(start,goal))return [goal]
    const prev=new Int32Array(count).fill(-1), queue=new Int32Array(count)
    let head=0, tail=0, best=-1, dist=Infinity
    const origin=Math.round(start[0]*4)+70+(Math.round(start[1]*4)+115)*width
    for(let k=-2;k<=2;k++) for(let j=-2;j<=2;j++){
      const i=origin+k*width+j
      if(grid[i] && visible(start,point(i))){
        prev[i]=i
        queue[tail++]=i
      }
    }
    while(head<tail){
      const i=queue[head++], [x,z]=point(i)
      const d=(x-goal[0])**2+(z-goal[1])**2
      if(d<dist){best=i;dist=d}
      if(d<.016)break
      for(const off of [-1,1,width,-width]){
        const next=i+off
        if(grid[next] && prev[next]===-1){
          prev[next]=i
          queue[tail++]=next
        }
      }
    }
    if(best<0)return []
    const reversed=[point(best)]
    while(best!==prev[best]){
      best=prev[best]
      reversed.push(point(best))
    }
    const route=[]
    let from=start
    for(let i=reversed.length-1;i>=0;){
      let j=i
      while(j>0 && visible(from,reversed[j-1])) j--
      if(!visible(from,reversed[j]))return []
      from=reversed[j]
      route.push(from)
      i=j-1
    }
    return route
  }
  return {clear,path,visible}
}
