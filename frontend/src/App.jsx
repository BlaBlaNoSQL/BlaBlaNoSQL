import { Navigate, Route, Routes } from "react-router";
import { RequireAuth } from "./components/RequireAuth.jsx";
import { AuthLayout } from "./layouts/AuthLayout.jsx";
import { PublicLayout } from "./layouts/PublicLayout.jsx";
import { EditTripPage } from "./pages/EditTripPage.jsx";
import { HomePage } from "./pages/HomePage.jsx";
import { LoginPage } from "./pages/LoginPage.jsx";
import { MyTripsPage } from "./pages/MyTripsPage.jsx";
import { ProfilePage } from "./pages/ProfilePage.jsx";
import { PublishPage } from "./pages/PublishPage.jsx";
import { RegisterPage } from "./pages/RegisterPage.jsx";
import { SearchPage } from "./pages/SearchPage.jsx";
import { TrackingPage } from "./pages/TrackingPage.jsx";
import { TripPage } from "./pages/TripPage.jsx";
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
                <Route path={ROUTES.search} element={<SearchPage />} />
                <Route path={ROUTES.trip} element={<TripPage />} />
                <Route element={<RequireAuth />}>
                    <Route path={ROUTES.profile} element={<ProfilePage />} />
                    <Route path={ROUTES.publish} element={<PublishPage />} />
                    <Route path={ROUTES.myTrips} element={<MyTripsPage />} />
                    <Route path={ROUTES.editTrip} element={<EditTripPage />} />
                    <Route path={ROUTES.tracking} element={<TrackingPage />} />
                </Route>
            </Route>
            {/* Any other address leads back to the home page */}
            <Route path="*" element={<Navigate to={ROUTES.home} replace />} />
        </Routes>
    );
}
