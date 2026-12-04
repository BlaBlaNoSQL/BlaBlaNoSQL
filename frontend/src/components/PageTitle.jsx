import { useEffect } from "react";
import { APP_NAME } from "../config.js";

/**
 * Main heading of a screen. It names the browser tab, and can take the focus after a navigation
 * (see useFocusOnNavigation).
 * @param {object} props
 * @param {string} props.title Name of the screen, shown in the browser tab
 * @param {string} [props.className]
 * @param {import("react").ReactNode} [props.children] Heading content, when it differs from the title
 */
export function PageTitle({ title, className, children }) {
    useEffect(() => {
        document.title = `${title} · ${APP_NAME}`;
    }, [title]);

    return (
        <h1 tabIndex={-1} className={className}>
            {children ?? title}
        </h1>
    );
}
