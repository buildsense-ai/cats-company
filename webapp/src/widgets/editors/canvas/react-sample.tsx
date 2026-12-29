import React, {useState} from 'react'
import {motion} from 'framer-motion'
import {ArrowUpRight, Shuffle} from 'lucide-react'

const inks = [
  ['杏子汽水', '#FFAE68', '#91452D', '#FFF4D9'],
  ['湖边薄荷', '#93DDBE', '#15534F', '#EDF3D9'],
  ['冰镇莓果', '#F896A6', '#792D50', '#FFF3E9']
]
type Props = {
  title?: string
  items?: {seq:number, title:string}[]
  onWork?: (id:number) => void
}

export default function ColorPress({title='今日色签',items=[],onWork}:Props) {
  const [n, set] = useState(0)
  const [name, sun, ink, paper] = inks[n]
  const work=items[n % items.length]
  return <main style={{background:paper,color:ink,transition:'background .4s,color .4s'}}
    className="p-5 sm:p-8 min-h-[280px]">
    <header className="flex items-center justify-between border-b pb-3 text-xs tracking-widest">
      <b>COLOR PRESS</b><span>{title} / 0{n+1}</span>
    </header>
    <div className="flex items-center justify-between py-6 gap-3">
      <div>
        <div className="text-xs tracking-widest">{sun}</div>
        <motion.h1 key={name} initial={{y:9,opacity:0}} animate={{y:0,opacity:1}}
          className="text-2xl sm:text-4xl font-serif font-bold my-2">{name}</motion.h1>
        <div className="flex gap-2 mt-5">
          {inks.map(([label,color],i)=><button key={label} aria-label={label} aria-pressed={n===i}
            onClick={()=>set(i)} style={{background:color,outline:n===i?'1px solid currentColor':'none'}}
            className="size-6 rounded-full cursor-pointer outline-offset-2"/>)}
        </div>
      </div>
      <motion.svg aria-hidden="true" viewBox="0 0 160 160" className="w-32 sm:w-44 shrink-0"
        animate={{rotate:n*45}} transition={{type:'spring',damping:13}}>
        {Array.from({length:12},(_,i)=><ellipse key={i} cx="80" cy="39" rx="16" ry="35"
          transform={'rotate('+i*30+' 80 80)'} fill={sun} stroke={ink} strokeWidth="1.2"/>)}
        <circle cx="80" cy="80" r="22" fill={paper} stroke={ink}/>
        <circle cx="74" cy="77" r="2" fill={ink}/><circle cx="86" cy="77" r="2" fill={ink}/>
        <path d="M73 84 Q80 92 87 84" stroke={ink} fill="none" strokeWidth="2"/>
      </motion.svg>
    </div>
    <footer className="flex flex-wrap items-center justify-between gap-3">
      <button onClick={()=>set((n+1)%inks.length)} style={{background:ink,color:paper}}
        className="flex gap-2 items-center cursor-pointer rounded-full px-4 py-2 text-sm">
        <Shuffle size={15}/>换一张
      </button>
      {work&&<button className="flex gap-1 items-center cursor-pointer text-sm"
        onClick={()=>onWork?.(work.seq)}>{work.title}<ArrowUpRight size={16}/></button>}
    </footer>
  </main>
}
