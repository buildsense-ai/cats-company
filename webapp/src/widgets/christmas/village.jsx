import React, { memo } from 'react';

// The painted panorama stays still. Only the chimney, windows and points of light move.
export const WinterVillage = memo(function WinterVillage() {
  return <>
    <div className="cc-winter-moon" aria-hidden="true" />
    <svg className="cc-winter-stars" aria-hidden="true" viewBox="0 0 1200 400" preserveAspectRatio="none">
      {Array.from({ length: 158 }, (_, i) => {
        const x = (i * 277 + i * i * 47) % 1201;
        const y = ((i * 137) % 407) * (1 - .27 * Math.sin(x / 380));
        return <circle key={i} cx={x} cy={y} r={.36 + (i % 7) * .09} opacity={.22 + (i % 9) * .065} />;
      })}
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
