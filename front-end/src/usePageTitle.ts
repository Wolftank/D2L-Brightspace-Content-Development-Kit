import { useEffect } from 'react';

/** Names the window after the screen the instructor is on. */
export function usePageTitle(screen: string) {
  useEffect(() => { document.title = screen + ' · D2L Content Development Kit'; }, [screen]);
}
