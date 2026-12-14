import * as React from "react";
import { useQuery } from "@tanstack/react-query";
import {
  Briefcase,
  CalendarCheck,
  CalendarDays,
  CalendarRange,
  ClipboardCheck,
  ClipboardList,
  FileSpreadsheet,
  History,
  LayoutDashboard,
  Link2,
  Package,
  ShieldCheck,
  ShoppingCart,
  UserCog,
  Users,
} from "lucide-react";

import { NavMain } from "@/components/nav-main";
import { NavUser } from "@/components/nav-user";
import { adminAPI, authAPI } from "@/api/services";
import {
  Sidebar,
  SidebarContent,
  SidebarFooter,
  SidebarHeader,
} from "@/components/ui/sidebar";

const navGroups = [
  {
    label: "Today",
    items: [
      { title: "Home", url: "/dashboard", icon: LayoutDashboard },
      { title: "Attendance", url: "/dashboard/attendance", icon: CalendarCheck },
      { title: "Sunday requests", url: "/dashboard/sunday-requests", icon: CalendarDays },
    ],
  },
  {
    label: "Jobs",
    items: [
      { title: "Jobs", url: "/dashboard/jobs", icon: Briefcase },
      { title: "Checklists", url: "/dashboard/checklists", icon: ClipboardList },
      { title: "Documents", url: "/dashboard/document-automation", icon: FileSpreadsheet },
    ],
  },
  {
    label: "People",
    items: [
      { title: "Installers", url: "/dashboard/workers", icon: Users },
      { title: "Who works where", url: "/dashboard/mappings", icon: Link2 },
      { title: "Work schedule", url: "/dashboard/roster", icon: CalendarRange },
    ],
  },
  {
    label: "Materials",
    items: [
      { title: "Order materials", url: "/dashboard/site-requisite", icon: ClipboardCheck },
      { title: "Past material orders", url: "/dashboard/bom", icon: History },
      { title: "Materials received", url: "/dashboard/site-grn", icon: Package },
      { title: "Purchase orders", url: "/dashboard/purchase-orders", icon: ShoppingCart },
    ],
  },
];

export function AppSidebar({ ...props }: React.ComponentProps<typeof Sidebar>) {
  // Use React Query cached user data (already fetched by ProtectedRoute)
  const { data: userData } = useQuery({
    queryKey: ["auth", "user"],
    queryFn: () => authAPI.getCurrentUser(),
    staleTime: 1000 * 60 * 5, // 5 minutes
  });

  const user = {
    name: userData?.name || (userData?.is_dev ? "Dev" : userData?.is_city_ops ? "City Ops" : userData?.is_superadmin ? "Superadmin" : "Supervisor"),
    email: userData?.email || "user@example.com",
    avatar: "/avatars/shadcn.jpg",
    is_superadmin: userData?.is_superadmin || false,
    is_dev: userData?.is_dev || false,
    is_city_ops: userData?.is_city_ops || false,
  };

  // Account administration is dev-only, so this group is appended at render time
  // rather than living in the static navGroups above.
  const isManager = Boolean(userData?.is_dev || userData?.is_superadmin || userData?.is_city_ops);
  const waiting = useQuery({
    queryKey: ["admin", "waiting-counts"],
    queryFn: () => adminAPI.getWaitingCounts(),
    refetchInterval: 60 * 1000,
    enabled: Boolean(userData),
  });
  // "?" when the count failed, so a broken count never reads as nothing waiting.
  const sum = (...parts: Array<number | null | undefined>) =>
    waiting.isError && !waiting.data ? "?" as const : parts.reduce<number>((total, n) => total + (n ?? 0), 0);
  const badges: Record<string, number | "?"> = {
    "/dashboard/workers": sum(waiting.data?.id_checks),
    "/dashboard/jobs": sum(waiting.data?.job_approvals),
    "/dashboard/purchase-orders": sum(waiting.data?.purchase_orders, waiting.data?.vendor_bills),
  };
  const peopleGroups = isManager
    ? navGroups.map((g) => g.label === "People"
        ? { ...g, items: [...g.items, { title: "Team", url: "/dashboard/team", icon: UserCog }] }
        : g)
    : navGroups;
  const groups = (userData?.is_dev
    ? [
        ...peopleGroups,
        {
          label: "Settings",
          items: [
            { title: "Dev", url: "/dashboard/dev", icon: ShieldCheck },
          ],
        },
      ]
    : peopleGroups
  ).map((g) => ({ ...g, items: g.items.map((i) => ({ ...i, badge: badges[i.url] })) }));

  return (
    <Sidebar collapsible="offcanvas" {...props}>
      <SidebarHeader className="p-3">
        {/* The lockup has dark lettering, so it sits on a light plate in both themes. */}
        <a
          href="https://www.modula.in/"
          target="_blank"
          rel="noopener noreferrer"
          aria-label="Visit Modula website"
          className="flex h-12 items-center rounded-lg border bg-card px-3"
        >
          <img src="/logo-light.svg" alt="Modula, a JSW Enterprise" className="h-7 w-auto dark:hidden" />
          <img src="/logo-dark.svg" alt="Modula, a JSW Enterprise" className="hidden h-7 w-auto dark:block" />
        </a>
      </SidebarHeader>
      <SidebarContent className="px-2 py-2">
        <NavMain groups={groups} />
      </SidebarContent>
      <SidebarFooter className="border-t border-sidebar-border pt-3">
        <NavUser user={user} />
      </SidebarFooter>
    </Sidebar>
  );
}
