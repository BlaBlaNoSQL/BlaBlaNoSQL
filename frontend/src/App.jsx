import { Navigate, Route, Routes } from "react-router";
import { PublicLayout } from "./layouts/PublicLayout.jsx";
import { HomePage } from "./pages/HomePage.jsx";
import { ROUTES } from "./routes.js";

export function App() {
    return (
        <Routes>
            <Route element={<PublicLayout />}>
                <Route path={ROUTES.home} element={<HomePage />} />
            </Route>
            {/* No other screen yet: an unknown address leads back to the home page */}
            <Route path="*" element={<Navigate to={ROUTES.home} replace />} />
        </Routes>
    );
}
