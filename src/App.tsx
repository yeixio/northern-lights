import { BrowserRouter, Navigate, Route, Routes } from "react-router-dom";
import { AuthProvider, useAuth } from "./auth/AuthProvider";
import { RequireAdmin, RequireMember } from "./auth/RequireMember";
import PublicLayout from "./components/PublicLayout";
import AppLayout from "./components/AppLayout";
import Home, { SectionPage } from "./pages/public/Home";
import Gallery from "./pages/public/Gallery";
import Resume from "./pages/public/Resume";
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
import Assistants from "./pages/app/Assistants";
import ServerLog from "./pages/app/ServerLog";
import ShareCard from "./pages/app/ShareCard";
import ConnectAssistant from "./pages/app/ConnectAssistant";
import { SiteProvider } from "./lib/site";
import PublicPostPage from "./pages/public/PublicPostPage";
import Contact from "./pages/public/Contact";
import Join from "./pages/public/Join";
import { t } from "./lib/i18n";

export default function App() {
  return (
    <AuthProvider>
      <ReadOnlyBanner />
      <StorageBanner />
      <BrowserRouter>
        <SiteProvider>
          <Routes>
            <Route path="professional/resume" element={<Resume />} />
            <Route element={<PublicLayout />}>
              <Route index element={<Home />} />
              <Route path="personal" element={<SectionPage kind="personal" />} />
              <Route path="professional" element={<SectionPage kind="professional" />} />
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
                <Route path="messages/s/:secretId" element={<Messages />} />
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
                  <Route path="admin/assistants" element={<Assistants />} />
                  <Route path="admin/logs" element={<ServerLog />} />
                  <Route path="admin/share" element={<ShareCard />} />
                  <Route path="admin/assistants/connect" element={<ConnectAssistant />} />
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

const gb = (bytes: number) => (bytes / 1024 ** 3).toFixed(1);

/** Tells admins when the site's storage is 80% full, and again more firmly at 95%. */
function StorageBanner() {
  const { storage, readOnly } = useAuth();
  if (!storage || readOnly || storage.percent < 80) return null;
  const vars = [gb(storage.used_bytes), gb(storage.quota_bytes)];
  const full = storage.percent >= 95;
  return (
    <p role="status" className={`px-4 py-2 text-center text-sm ${full ? "bg-red-100 text-red-900" : "bg-amber-100 text-amber-900"}`}>
      {full
        ? t("This site's storage is almost full ({0} of {1} GB). Uploads will stop when it's full: remove old photos or videos, or add storage.", vars)
        : t("This site has used {0} of its {1} GB of storage.", vars)}
    </p>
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
