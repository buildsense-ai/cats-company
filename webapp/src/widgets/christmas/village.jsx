import React, { memo } from 'react';

// Batch the static stars by opacity instead of mounting 158 SVG nodes on each visit.
const starPaths = Array(9).fill('');
for (let i = 0; i < 158; i++) {
  const x = (i * 277 + i * i * 47) % 1201;
  const y = ((i * 137) % 407) * (1 - .27 * Math.sin(x / 380));
  const r = .36 + (i % 7) * .09;
  starPaths[i % 9] += `M${x - r} ${y}a${r} ${r} 0 1 0 ${2 * r} 0a${r} ${r} 0 1 0 ${-2 * r} 0Z`;
}

// The painted panorama stays still. Only the chimney, windows and points of light move.
export const WinterVillage = memo(function WinterVillage() {
  return <>
    <div className="cc-winter-moon" aria-hidden="true" />
    <svg className="cc-winter-stars" aria-hidden="true" viewBox="0 0 1200 400" preserveAspectRatio="none">
      <g>{starPaths.map((d,i) => <path key={i} d={d} opacity={.22 + i * .065}/>)}</g>
      {[[54,167],[194,238],[366,147],[411,46],[630,182],[774,118],[837,299],[1070,178],[1140,322]].map(([x,y],i) =>
        <path key={i} transform={'translate('+x+' '+y+') scale('+(.48 + i % 3 * .25)+')'}
          d="M0-6Q.42-.45 4 0Q.4.45 0 6Q-.4.4-4 0Q-.42-.4 0-6" style={{animationDelay: i * -2.1 + 's'}} />)}
    </svg>
    <div className="cc-winter-hills" aria-hidden="true">
      <div className="cc-cabin-smoke"><i/><i/><i/></div>
      <div className="cc-cabin-glow" />
      <div className="cc-lantern-glow" />
    </div>
  </>;
});
