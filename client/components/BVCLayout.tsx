import * as React from "react";
import { Snowfall, ChristmasLights } from "./ChristmasDecor";
import { SidebarAppearance } from "./AppearanceControls";
import AchievementUnlocked from "./AchievementUnlocked";
import { useAuth } from "@/_core/hooks/useAuth";
import { trpc } from "@/lib/trpc";
import { cn } from "@/lib/utils";
import {
  Bell,
  Calendar,
  CalendarDays,
  CreditCard,
  FileText,
  Images,
  LayoutDashboard,
  LogOut,
  Menu,
  Megaphone,
  MessageCircle,
  Music2,
  Headphones,
  Settings,
  ShoppingBag,
  UserCircle,
  Users,
  Users2,
  Video,
  X,
  Banknote,
} from "lucide-react";
import { getDisplayName } from "@shared/const";
import { useState, useEffect } from "react";
import { Link, useLocation } from "wouter";
import { updateAppBadge } from "@/lib/appBadge";
import NotificationPrompt from "./NotificationPrompt";
import AdminViewingAsMember from "./AdminViewingAsMember";
import { getLoginUrl } from "@/const";
import PendingApproval from "@/pages/PendingApproval";

const NAV_ITEMS: { section?: string; href: string; label: string; icon: React.ElementType; roles: string[] }[] = [
  { href: "/dashboard", label: "Dashboard", icon: LayoutDashboard, roles: ["user", "admin"] },
  { href: "/notifications", label: "Notifications", icon: Bell, roles: ["user", "admin"] },
  { href: "/announcements", label: "Announcements", icon: Megaphone, roles: ["user", "admin"] },
  { section: "Rehearsals", href: "/attendance", label: "Attendance", icon: Calendar, roles: ["admin"] },
  { href: "/live-streams", label: "Live Rehearsals", icon: Video, roles: ["user", "admin"] },
  { href: "/calendar", label: "Calendar", icon: CalendarDays, roles: ["user", "admin"] },
  { href: "/events", label: "Performances", icon: CalendarDays, roles: ["user", "admin"] },
  { section: "Community", href: "/gallery", label: "Gallery", icon: Images, roles: ["user", "admin"] },
  { href: "/messages", label: "Chat", icon: MessageCircle, roles: ["user", "admin"] },
  { href: "/groups", label: "Groups", icon: Users2, roles: ["user", "admin"] },
  { href: "/members", label: "Members", icon: Users, roles: ["user", "admin"] },
  { section: "Music", href: "/library", label: "Music Library", icon: Music2, roles: ["user", "admin"] },
  { href: "/rehearsal-recordings", label: "Rehearsal Recordings", icon: Headphones, roles: ["user", "admin"] },
  { href: "/documents", label: "Forms & Documents", icon: FileText, roles: ["user", "admin"] },
  { section: "Account", href: "/shop", label: "Shop", icon: ShoppingBag, roles: ["user", "admin"] },
  { href: "/payments", label: "Payments", icon: CreditCard, roles: ["user", "admin"] },
  { href: "/financials", label: "Financials", icon: Banknote, roles: ["admin"] },
  { href: "/profile", label: "My Profile", icon: UserCircle, roles: ["user", "admin"] },
  { href: "/admin", label: "Admin Panel", icon: Settings, roles: ["admin"] },
];

// Sidebar colour tokens — black.
//
// It was black once, went navy in the November overhaul, and on a phone the
// navy top bar laid over a light page came out slate grey. Black is what the
// choir asked for, and it is what makes the gold logo and the gold active
// item read as gold rather than as yellow on blue.
//
// Neutral, not tinted: #09090b, with a faint warm glow at the top so the
// panel has a light source rather than being a flat hole in the page.
const SIDEBAR_BG = "#09090b";
const SIDEBAR_GRADIENT =
  "radial-gradient(120% 34% at 0% 0%, oklch(0.78 0.17 75 / 0.10), transparent 70%), linear-gradient(180deg, #111113 0%, #09090b 60%)";
const SIDEBAR_BORDER = "rgb(255 255 255 / 0.07)";
const SIDEBAR_TEXT_MUTED = "#8b8b94";
const SIDEBAR_TEXT = "#d4d4d8";
const GOLD = "oklch(0.78 0.17 75)";
const TEAL = "var(--ka-055-014-185)";

export default function BVCLayout({ children, noPadding }: { children: React.ReactNode; noPadding?: boolean }) {
  const { user, loading, logout } = useAuth();
  const [location] = useLocation();
  const [sidebarOpen, setSidebarOpen] = useState(false);

  const { data: unread } = trpc.notifications.unread.useQuery(undefined, {
    enabled: !!user,
    refetchInterval: 30000,
  });
  const { data: unreadSummary } = trpc.notifications.unreadSummary.useQuery(undefined, {
    enabled: !!user,
    refetchInterval: 30000,
  });

  const unreadCount = unread?.length ?? 0;
  const unreadMsgCount = unreadSummary?.unreadMessages ?? 0;
  const unreadAnnouncementCount = unreadSummary?.unreadAnnouncements ?? 0;

  // The home-screen icon carries the same number as the bell, so the icon and
  // the app never disagree. The query above already refetches every 30s, so
  // the badge follows it without a timer of its own, and clears itself the
  // moment the count reaches zero — including on sign-out, where `enabled`
  // goes false, `unread` empties and this runs with 0.
  useEffect(() => {
    updateAppBadge(user ? unreadCount : 0);
  }, [user, unreadCount]);

  if (loading) {
    return (
      <div className="min-h-screen flex items-center justify-center" style={{ background: SIDEBAR_BG }}>
        <div
          className="w-10 h-10 rounded-full border-4 border-t-transparent animate-spin"
          style={{ borderColor: GOLD, borderTopColor: "transparent" }}
        />
      </div>
    );
  }

  if (!user) {
    window.location.href = getLoginUrl();
    return null;
  }

  // Block pending/denied users — show a holding screen instead of the app
  const userStatus = (user as any).status as string | undefined;
  if (userStatus === "pending") {
    return <PendingApproval status="pending" />;
  }
  if (userStatus === "denied") {
    return <PendingApproval status="denied" />;
  }

  // Redirect new members to complete their profile on first login
  // Skip if already on /profile to avoid a redirect loop
  const needsProfileSetup = !user.firstName && location !== "/profile";
  if (needsProfileSetup) {
    window.location.replace("/profile?setup=1");
    return null;
  }

  const role = user.role as "user" | "admin";
  // Each item belongs to the last section declared above it, and a heading
  // shows over the first item of a section that this person can see. Tying
  // the heading to one item would lose "Rehearsals" for members, who cannot
  // see Attendance, the item it sits on.
  let currentSection = "";
  const visibleNav = NAV_ITEMS.map((n) => {
    if (n.section) currentSection = n.section;
    return { ...n, group: currentSection };
  })
    .filter((n) => n.roles.includes(role))
    .map((n, i, all) => ({ ...n, heading: n.group && n.group !== all[i - 1]?.group ? n.group : undefined }));

  const SidebarContent = () => (
    <div className="bvc-chrome flex flex-col h-full" style={{ background: SIDEBAR_BG, backgroundImage: SIDEBAR_GRADIENT }}>
      {/* Logo */}
      <div
        className="flex items-center gap-3 px-5 py-5 border-b"
        style={{ borderColor: SIDEBAR_BORDER }}
      >
        <img
          src="/bvc-logo.webp"
          alt="BVC"
          className="h-10 w-auto drop-shadow-[0_2px_8px_oklch(0.78_0.17_75_/_0.35)]"
        />
        <span
          className="font-display font-bold text-sm leading-tight"
          style={{ color: GOLD }}
        >
          Bundaberg<br />Voice Collective
        </span>
      </div>
      <ChristmasLights />

      {/* Nav */}
      <nav className="flex-1 px-3 py-4 space-y-0.5 overflow-y-auto">
        {visibleNav.map(({ heading, href, label, icon: Icon }) => {
          const active = location === href || (href !== "/" && location.startsWith(href));
          const badgeCount =
            label === "Notifications" ? unreadCount :
            label === "Announcements" ? unreadAnnouncementCount :
            label === "Chat" ? unreadMsgCount : 0;

          return (
            <React.Fragment key={href}>
            {/* A quiet heading over each group. Twenty items in one column is
                a list you read; in five short groups it is one you scan. The
                order is exactly what it was. */}
            {heading && (
              <p
                className="px-3 pt-5 pb-1.5 text-[11px] font-semibold uppercase tracking-[0.12em]"
                style={{ color: SIDEBAR_TEXT_MUTED }}
              >
                {heading}
              </p>
            )}
            <Link
              href={href}
              onClick={() => setSidebarOpen(false)}
              className={cn(
                "relative flex items-center gap-3 px-3 py-2.5 rounded-xl text-sm font-medium group",
                "[transition:background-color_var(--dur-fast)_var(--ease-bvc),color_var(--dur-fast)_var(--ease-bvc),transform_var(--dur-fast)_var(--ease-bvc)]",
                "active:scale-[0.98]",
                active
                  ? "bvc-nav-active font-semibold [box-shadow:0_4px_14px_-4px_oklch(0.78_0.17_75_/_0.55)]"
                  : "hover:bg-white/[0.06] hover:text-white",
              )}
              style={
                active
                  ? {
                      backgroundImage:
                        "linear-gradient(135deg, oklch(0.84 0.16 80) 0%, oklch(0.76 0.17 72) 100%)",
                      color: "#09090b",
                    }
                  : { color: SIDEBAR_TEXT }
              }
            >
              {/* The marker on the rail itself. Colour alone carries the
                  current page otherwise, and gold on navy is not a
                  difference everybody can see. */}
              {active && (
                <span
                  className="absolute -left-3 top-1/2 -translate-y-1/2 h-6 w-1 rounded-r-full"
                  style={{ background: GOLD }}
                />
              )}
              <Icon
                className={cn(
                  "w-4 h-4 shrink-0 [transition:transform_var(--dur)_var(--ease-bvc)]",
                  !active && "group-hover:scale-110",
                )}
              />
              <span className="flex-1">{label}</span>
              {badgeCount > 0 && (
                <span
                  className="text-xs font-bold rounded-full px-1.5 py-0.5 min-w-[20px] text-center"
                  style={{ background: TEAL, color: "white" }}
                >
                  {badgeCount > 99 ? "99+" : badgeCount}
                </span>
              )}
            </Link>
            </React.Fragment>
          );
        })}
      </nav>

      {/* User footer */}
      <div className="px-3 py-3 border-t" style={{ borderColor: SIDEBAR_BORDER }}>
        <SidebarAppearance />
        <div className="flex items-center gap-3 mb-2 px-2 py-2 rounded-xl bg-white/[0.04]">
          {(user as any).avatarUrl ? (
            <img
              src={(user as any).avatarUrl}
              alt={user.name ?? "Avatar"}
              className="w-8 h-8 rounded-full object-cover shrink-0"
              style={{ border: `1.5px solid ${TEAL}` }}
            />
          ) : (
            <div
              className="w-8 h-8 rounded-full flex items-center justify-center text-sm font-bold shrink-0"
              style={{ background: TEAL, color: "white" }}
            >
              {getDisplayName(user, "?").charAt(0).toUpperCase()}
            </div>
          )}
          <div className="min-w-0">
            <p className="text-sm font-medium truncate" style={{ color: "#f3f4f6" }}>
              {getDisplayName(user, "Member")}
            </p>
            <p className="text-xs capitalize" style={{ color: SIDEBAR_TEXT_MUTED }}>
              {role === "admin" ? "Administrator" : "Member"}
            </p>
          </div>
        </div>
        <button
          onClick={() => logout()}
          className="flex items-center gap-2 text-xs w-full px-2.5 py-2 rounded-lg text-[#8b8b94] hover:bg-white/[0.06] hover:text-white [transition:background-color_var(--dur-fast)_var(--ease-bvc),color_var(--dur-fast)_var(--ease-bvc)]"
        >
          <LogOut className="w-3.5 h-3.5" />
          Sign out
        </button>
      </div>
    </div>
  );

  return (
    <div className="flex min-h-screen">
      {/* Desktop sidebar */}
      <Snowfall />
      <aside
        className="bvc-chrome hidden md:flex flex-col w-60 shrink-0 fixed inset-y-0 left-0 z-30"
        style={{ background: SIDEBAR_BG, backgroundImage: SIDEBAR_GRADIENT }}
      >
        <SidebarContent />
      </aside>

      {/* Mobile sidebar overlay */}
      {sidebarOpen && (
        <div className="md:hidden fixed inset-0 z-40 flex">
          <div
            className="fixed inset-0 bg-black/60 supports-[backdrop-filter:blur(0px)]:backdrop-blur-sm animate-fade-in"
            onClick={() => setSidebarOpen(false)}
          />
          <aside
            className="bvc-chrome relative z-50 w-64 flex flex-col animate-slide-in-left [box-shadow:var(--shadow-overlay)]"
            style={{ background: SIDEBAR_BG, backgroundImage: SIDEBAR_GRADIENT }}
          >
            <button
              className="absolute top-4 right-4"
              style={{ color: SIDEBAR_TEXT }}
              onClick={() => setSidebarOpen(false)}
            >
              <X className="w-5 h-5" />
            </button>
            <SidebarContent />
          </aside>
        </div>
      )}

      {/* Main content */}
      <div className="flex-1 md:ml-60 flex flex-col min-h-screen">
        {/* Mobile topbar */}
        {/* Black, and nearly opaque. The old bar was translucent navy, and
            over a light page translucent navy is grey. The padding-top keeps
            the logo clear of the clock when BVC is opened from the Home
            Screen, where the page runs up under the status bar. */}
        <header
          className="bvc-chrome md:hidden flex items-center justify-between px-4 h-14 box-content pt-[env(safe-area-inset-top)] sticky top-0 z-20 glass border-b"
          style={{ borderColor: SIDEBAR_BORDER }}
        >
          <button
            onClick={() => setSidebarOpen(true)}
            aria-label="Open menu"
            className="p-1.5 -ml-1.5 rounded-xl active:scale-90 [transition:transform_var(--dur-fast)_var(--ease-bvc),background-color_var(--dur-fast)_var(--ease-bvc)] active:bg-white/10"
            style={{ color: GOLD }}
          >
            <Menu className="w-6 h-6" />
          </button>
          <img src="/bvc-logo.webp" alt="BVC" className="h-8 w-auto" />
          {/* To /notifications, not /announcements. The number counts every
              kind of unread — new music, documents, performances — and the
              announcements page can only clear announcements, so tapping the
              bell used to leave most of the count exactly where it was. */}
          <Link
            href="/notifications"
            className="relative p-1.5 -mr-1.5 rounded-xl active:scale-90 [transition:transform_var(--dur-fast)_var(--ease-bvc),background-color_var(--dur-fast)_var(--ease-bvc)] active:bg-white/10"
            aria-label={unreadCount > 0 ? `${unreadCount} unread` : "Notifications"}
            style={{ color: GOLD }}
          >
            <Bell className="w-5 h-5" />
            {unreadCount > 0 && (
              <span
                // min-width rather than a fixed 16px square: at two digits a
                // fixed square clipped the number, and a member with twelve
                // unread saw "1".
                className="absolute top-0 right-0 min-w-[18px] h-[18px] px-1 text-[11px] leading-none rounded-full flex items-center justify-center font-bold animate-badge-pop [box-shadow:0_0_0_2px_#09090b]"
                style={{ background: TEAL, color: "white" }}
              >
                {unreadCount > 99 ? "99+" : unreadCount}
              </span>
            )}
          </Link>
        </header>

        {/* min-w-0 because a flex item defaults to min-width:auto, so one wide
            child — a long address that cannot wrap, a table, a chart that
            mismeasured — stretches the whole page and shifts every heading off
            the left of the screen. overflow-x-clip rather than hidden: clip
            does not make this a scroll container, so overflow-y stays visible
            and the page keeps scrolling normally. Measured at 390px: a page
            that was 525px wide becomes 390px. */}
        {/* Above the page, not inside it, so it is on every screen rather
            than only the one nobody could reach. Renders nothing once they
            have turned notifications on, or dismissed it this week. */}
        {/* An admin who has put their rights down needs telling why half the
            app has vanished, and needs the way back without hunting. */}
        {/* Candy-cane stripe, Christmas theme only (display:none otherwise).
            Sticky under the phone header; on a desktop it runs along the top. */}
        <div className="bvc-candy sticky top-[calc(3.5rem+env(safe-area-inset-top))] md:top-0 z-20" aria-hidden="true" />
        <AchievementUnlocked userId={user.id} />
        <AdminViewingAsMember user={user} />
        <NotificationPrompt />

        {/* Keyed on the route so the animation re-runs on every navigation:
            moving between pages becomes a movement rather than a swap. */}
        <main
          key={location}
          className={
            noPadding
              ? "flex-1 flex flex-col overflow-hidden"
              : "flex-1 p-4 sm:p-6 min-w-0 overflow-x-clip page-enter"
          }
        >
          {children}
        </main>
      </div>
    </div>
  );
}
