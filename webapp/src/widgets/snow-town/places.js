export const places={
 office:{name:'炉火邮局',to:[4,-1.62],at:[4,1.42,-2.1],r:1.2,hint:'小巴的信'},
 tower:{name:'山顶天文台',to:[-7,-14.75],at:[-7,5.5,-18],r:2.54,hint:'年度星座'},
 mill:{name:'风车工坊',to:[-9,-3.52],at:[-9,2.15,-6],r:2.25,hint:'创作记录'},
 beacon:{name:'东岬灯塔',to:[10,-11.55],at:[10,3.52,-14],r:2.05,hint:'最晚任务'},
 station:{name:'松湾车站',to:[7,9.2],at:[7,1.77,7.55],r:2.1,hint:'月度折线图'},
}
export const cottages=[[-2,-18],[2,-18],[6,-18],[12,-8],[-12,-14],[2,-11]]
export const obstacles=[[-9,-6,2.15],[10,-14,1.83],[-8,6,.82],[-11,-10,.35],...cottages.map(([x,z])=>[x,z,1.64])]
export const stationBounds=[4.45,9.55,5.37,8.26]
export function clearSite(x,z){
 return obstacles.some(([u,v,r])=>Math.hypot(x-u,z-v)<r+1.32)
  ||Object.values(places).some(({to:[u,v]})=>Math.hypot(x-u,z-v)<1.42)
  ||(x>3.96&&x<10.5&&z>4.7&&z<11)
}
export const roads=[
 [[-1,11],[-1,4],[-1,-1.8],[.45,-2],[4,-1.62]],
 [[-1,-1.8],[-3.3,-7],[-6,-12],[-7,-14.75]],
 [[-1,-1.8],[-4,-2.5],[-9,-3.52],[-11.8,-5],[-11,-8.55]],
 [[-3.3,-7],[.5,-8.5],[7.6,-9.3],[10,-11.55]],
 [[-8,7.82],[-4.5,7.33],[-1,5.7],[3,8.9],[7,9.2]],
 [[-7,-14.75],[-2,-15.8],[6,-15.8],[7.6,-9.3]]
]
export function streetDistance(x,z){
 let best=50
 for(const road of roads)for(let i=1;i<road.length;i++){
   const a=road[i-1],b=road[i],u=b[0]-a[0],v=b[1]-a[1]
   const k=Math.max(0,Math.min(1,((x-a[0])*u+(z-a[1])*v)/(u*u+v*v)))
   best=Math.min(best,Math.hypot(x-a[0]-u*k,z-a[1]-v*k))
 }
 return best
}
