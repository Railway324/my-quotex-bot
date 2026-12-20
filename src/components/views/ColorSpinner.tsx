import React from 'react';

export function ColorSpinner({ size = 'md' }: { size?: 'sm' | 'md' }) {
  const dim = size === 'sm' ? 'w-3.5 h-3.5 border-[2px]' : 'w-4 h-4 border-[2.5px]';
  return (
    <span
      aria-hidden="true"
      className={`inline-block shrink-0 rounded-full ${dim} border-t-[#22D3EE] border-r-[#16C784] border-b-[#F5B82E] border-l-rose-400 animate-spin`}
    />
  );
}
