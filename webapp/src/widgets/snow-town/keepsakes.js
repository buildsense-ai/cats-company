import {stops} from './year.js'
export const positions={tower:[50,17,18,28],mill:[81,25,25,36],beacon:[81,66,22,35],station:[18,72,22,23]}
export {stops}
export const storageKey=(key,year)=>'snow-post:visits:v2:'+key+':'+year
export function restore(key){
 try{
   const value=JSON.parse(localStorage.getItem(key)||'{}')
   const found=stops.filter(k=>value.found?.includes(k))
   return {found,opened:found.length===stops.length&&!!value.opened,started:!!value.started}
 }catch{return {found:[],opened:false,started:false}}
}
export function remember(key,value){
 try{localStorage.setItem(key,JSON.stringify(value));return true}catch{return false}
}
