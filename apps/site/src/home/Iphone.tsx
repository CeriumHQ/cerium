import type { ReactNode } from "react";

/** An iPhone 16 Pro around its screen, which is 402 by 874 points. Its measures are in `--pt`; see home.css. */
export function Iphone({ children }: { children: ReactNode }) {
  return (
    <div className="iphone">
      <i className="iphone-key" data-key="action" />
      <i className="iphone-key" data-key="up" />
      <i className="iphone-key" data-key="down" />
      <i className="iphone-key" data-key="side" />
      <div className="iphone-glass">
        {children}
        <div className="iphone-top" aria-hidden="true">
          <span>9:41</span>
          <i className="iphone-island" />
          <svg viewBox="0 0 78 13" fill="currentColor">
            <path d="M0 9.300q0-1 1-1h1.200q1 0 1 1v2.700q0 1-1 1H1q-1 0-1-1zM5.200 6.600q0-1 1-1h1.200q1 0 1 1V12q0 1-1 1H6.200q-1 0-1-1zM10.400 3.800q0-1 1-1h1.200q1 0 1 1V12q0 1-1 1h-1.200q-1 0-1-1zM15.600 1q0-1 1-1h1.200q1 0 1 1v11q0 1-1 1h-1.200q-1 0-1-1z" />
            <path d="M34.400 2.700c2.400 0 4.600.9 6.300 2.500.1.100.3.100.4 0l1.200-1.200c.1-.1.1-.3 0-.4a11.300 11.300 0 0 0-15.800 0c-.1.1-.1.300 0 .400l1.200 1.200c.1.100.3.100.4 0a9.100 9.100 0 0 1 6.300-2.500zm0 4c1.300 0 2.500.5 3.500 1.300.1.100.3.100.4 0l1.200-1.200c.1-.1.1-.3 0-.4a7.400 7.400 0 0 0-10.200 0c-.1.1-.1.300 0 .400L30.500 8c.1.100.3.100.4 0 1-.8 2.200-1.300 3.500-1.300zm2.300 2.900c.1-.1.1-.3 0-.4a3.600 3.600 0 0 0-4.600 0c-.1.1-.1.300 0 .400l2.100 2.100c.1.100.3.100.4 0z" />
            <rect
              x="50.500"
              y=".5"
              width="24"
              height="12"
              rx="3.800"
              fill="none"
              stroke="currentColor"
              opacity=".4"
            />
            <path d="M76 4.300v4.400c.9-.4 1.500-1.200 1.500-2.200s-.6-1.800-1.500-2.200z" opacity=".45" />
            <rect x="52" y="2" width="21" height="9" rx="2.500" />
          </svg>
        </div>
        <i className="iphone-home" aria-hidden="true" />
      </div>
    </div>
  );
}
