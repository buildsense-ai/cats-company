// Original two-voice music-box motif; no samples or automatic playback.
export function chimes(){
 const audio=new AudioContext()
 const master=audio.createGain()
 master.gain.value=.13
 master.connect(audio.destination)
 function bell(hz,length,volume,delay=0){
   if(audio.state!=='running')return
   const start=audio.currentTime+delay
   const osc=audio.createOscillator(),env=audio.createGain()
   osc.frequency.value=hz
   env.gain.setValueAtTime(.0001,start)
   env.gain.exponentialRampToValueAtTime(volume,start+.023)
   env.gain.exponentialRampToValueAtTime(.0001,start+length)
   osc.connect(env);env.connect(master);osc.start(start);osc.stop(start+length+.02)
   osc.onended=()=>{osc.disconnect();env.disconnect()}
 }
 const notes=[0,7,12,16,14,7,4,null,-3,4,9,12,16,14,9,null,-5,2,7,11,12,7,2,null,-7,0,4,7,12,4,0,null]
 let i=0
 const id=setInterval(()=>{
   const n=notes[i]
   if(!document.hidden&&n!=null){
     const pitch=293.66*2**(n/12)
     bell(pitch,2.3,.46);bell(pitch*2,1,.081)
     if(i%8===0)bell(pitch/2,3,.56)
   }
   i=(i+1)%notes.length
 },520)
 audio.resume()
 return {finish(){[587,740,880,1175].forEach((n,i)=>bell(n,1.7,.28,i*.14))},ping(){bell(880,1.2,.37);bell(1318.51,1,.22,.14)},stop(){clearInterval(id);audio.close()}}
}
