/// <reference types="vite/client" />

import { forwardRef, type SVGProps } from "react";
import markUrl from "./icon.svg?url&no-inline";

export const CharDeskMark = forwardRef<SVGSVGElement, SVGProps<SVGSVGElement>>(
  function CharDeskMark({ style, ...props }, ref) {
    return <svg ref={ref} width={16} height={16} viewBox="0 0 16 16" fill="currentColor"
      aria-hidden="true" focusable="false" {...props}
      style={{ mask: `url("${markUrl}") center / contain no-repeat`, ...style }}>
      <rect width={16} height={16} />
    </svg>;
  },
);
