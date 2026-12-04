import { Navigate, Route, Routes } from "react-router";
import { RequireAuth } from "./components/RequireAuth.jsx";
import { AuthLayout } from "./layouts/AuthLayout.jsx";
import { PublicLayout } from "./layouts/PublicLayout.jsx";
import { HomePage } from "./pages/HomePage.jsx";
import { LoginPage } from "./pages/LoginPage.jsx";
import { ProfilePage } from "./pages/ProfilePage.jsx";
import { RegisterPage } from "./pages/RegisterPage.jsx";
import { ROUTES } from "./routes.js";

export function App() {
    return (
        <Routes>
            <Route element={<AuthLayout />}>
                <Route path={ROUTES.login} element={<LoginPage />} />
                <Route path={ROUTES.register} element={<RegisterPage />} />
            </Route>
            <Route element={<PublicLayout />}>
                <Route path={ROUTES.home} element={<HomePage />} />
                <Route element={<RequireAuth />}>
                    <Route path={ROUTES.profile} element={<ProfilePage />} />
                </Route>
            </Route>
            {/* No other screen yet: an unknown address leads back to the home page */}
            <Route path="*" element={<Navigate to={ROUTES.home} replace />} />
        </Routes>
    );
}
