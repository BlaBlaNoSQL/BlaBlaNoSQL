import { useEffect, useRef } from "react";
import { useLocation } from "react-router";

/**
 * After each navigation, moves the focus to the heading of the new screen, so that keyboard and
 * screen reader users land on it (docs/front/accessibilite.md, §3). When the page has just been
 * loaded, the focus is left at the top of the document. A navigation that keeps the screen on display (a search
 * filter, a tab) passes `state: { keepFocus: true }`: the focus then stays on the control that was used.
 * @param {import("react").RefObject<HTMLElement | null>} screenRef Element that contains the screen
 */
export function useFocusOnNavigation(screenRef) {
    const { key, state } = useLocation();
    const keepFocus = state?.keepFocus === true;
    const shownKey = useRef(key);

    useEffect(() => {
        if (shownKey.current === key) return;
        shownKey.current = key;
        if (!keepFocus) screenRef.current?.querySelector("h1")?.focus();
    }, [key, keepFocus, screenRef]);
}
