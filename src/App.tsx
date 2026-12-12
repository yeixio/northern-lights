import { BrowserRouter, Navigate, Route, Routes } from "react-router-dom";
import { AuthProvider, useAuth } from "./auth/AuthProvider";
import { RequireAdmin, RequireMember } from "./auth/RequireMember";
import PublicLayout from "./components/PublicLayout";
import AppLayout from "./components/AppLayout";
import Home from "./pages/public/Home";
import Gallery from "./pages/public/Gallery";
import AlbumView from "./pages/public/AlbumView";
import Login from "./pages/public/Login";
import SetPassword from "./pages/public/SetPassword";
import Feed from "./pages/app/Feed";
import People from "./pages/app/People";
import ProfilePage from "./pages/app/ProfilePage";
import Messages from "./pages/app/Messages";
import Albums from "./pages/app/Albums";
import AlbumManage from "./pages/app/AlbumManage";
import ImportPage from "./pages/app/ImportPage";
import Invite from "./pages/app/Invite";
import Events from "./pages/app/Events";
import SearchPage from "./pages/app/SearchPage";
import GetApp from "./pages/app/GetApp";
import Admin from "./pages/app/Admin";
import Appearance from "./pages/app/Appearance";
import Account from "./pages/app/Account";
import Notifications from "./pages/app/Notifications";
import PostPage from "./pages/app/PostPage";
import SiteSettings from "./pages/app/SiteSettings";
import { SiteProvider } from "./lib/site";
import PublicPostPage from "./pages/public/PublicPostPage";
import Contact from "./pages/public/Contact";
import Join from "./pages/public/Join";
import { t } from "./lib/i18n";

export default function App() {
  return (
    <AuthProvider>
      <ReadOnlyBanner />
      <BrowserRouter>
        <SiteProvider>
          <Routes>
            <Route element={<PublicLayout />}>
              <Route index element={<Home />} />
              <Route path="gallery" element={<Gallery />} />
              <Route path="gallery/:id" element={<AlbumView />} />
              <Route path="updates/:id" element={<PublicPostPage />} />
              <Route path="contact" element={<Contact />} />
              <Route path="login" element={<Login />} />
              <Route path="join" element={<Join />} />
              <Route path="setup" element={<SetPassword mode="setup" />} />
              <Route path="welcome" element={<SetPassword mode="welcome" />} />
              <Route path="reset-password" element={<SetPassword mode="reset" />} />
            </Route>
            <Route path="app" element={<RequireMember />}>
              <Route element={<AppLayout />}>
                <Route index element={<Feed />} />
                <Route path="posts/:id" element={<PostPage />} />
                <Route path="notifications" element={<Notifications />} />
                <Route path="people" element={<People />} />
                <Route path="people/:id" element={<ProfilePage />} />
                <Route path="messages" element={<Messages />} />
                <Route path="messages/:id" element={<Messages />} />
                <Route path="messages/g/:groupId" element={<Messages />} />
                <Route path="albums" element={<Albums />} />
                <Route path="albums/:id" element={<AlbumManage />} />
                <Route path="import/:source" element={<ImportPage />} />
                <Route path="invite" element={<Invite />} />
                <Route path="events" element={<Events />} />
                <Route path="search" element={<SearchPage />} />
                <Route path="settings" element={<Appearance />} />
                <Route path="account" element={<Account />} />
                <Route path="get-app" element={<GetApp />} />
                <Route element={<RequireAdmin />}>
                  <Route path="admin" element={<Admin />} />
                  <Route path="admin/site" element={<SiteSettings />} />
                </Route>
              </Route>
            </Route>
            <Route path="*" element={<Navigate to="/" replace />} />
          </Routes>
        </SiteProvider>
      </BrowserRouter>
    </AuthProvider>
  );
}

/** Shown on every page while the site is read-only. */
function ReadOnlyBanner() {
  const { readOnly } = useAuth();
  if (!readOnly) return null;
  return (
    <p role="status" className="bg-amber-100 px-4 py-2 text-center text-sm text-amber-900">
      {t("This site is read-only for now. You can look around, but not post or change anything.")}
    </p>
  );
}
