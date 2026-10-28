import * as React from "react";
import { useQuery } from "@tanstack/react-query";
import {
  Briefcase,
  CalendarCheck,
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
  Users,
} from "lucide-react";

import { NavMain } from "@/components/nav-main";
import { NavUser } from "@/components/nav-user";
import { authAPI } from "@/api/services";
import {
  Sidebar,
  SidebarContent,
  SidebarFooter,
  SidebarHeader,
} from "@/components/ui/sidebar";

const navGroups = [
  {
    label: "Overview",
    items: [
      {
        title: "Dashboard",
        url: "/dashboard",
        icon: LayoutDashboard,
      },
    ],
  },
  {
    label: "Field Operations",
    items: [
      {
        title: "Jobs",
        url: "/dashboard/jobs",
        icon: Briefcase,
      },
      {
        title: "Checklists",
        url: "/dashboard/checklists",
        icon: ClipboardList,
      },
      {
        title: "Documents",
        url: "/dashboard/document-automation",
        icon: FileSpreadsheet,
      },
    ],
  },
  {
    label: "Field Staff",
    items: [
      {
        title: "IP Personnel",
        url: "/dashboard/workers",
        icon: Users,
      },
      {
        title: "Mappings",
        url: "/dashboard/mappings",
        icon: Link2,
      },
      {
        title: "Attendance",
        url: "/dashboard/attendance",
        icon: CalendarCheck,
      },
      {
        title: "Roster",
        url: "/dashboard/roster",
        icon: CalendarRange,
      },
    ],
  },
  {
    label: "Inventory & Logistics",
    items: [
      {
        title: "Site GRN",
        url: "/dashboard/site-grn",
        icon: Package,
      },
      {
        title: "Site Requisite History",
        url: "/dashboard/bom",
        icon: History,
      },
      {
        title: "Site Requisite",
        url: "/dashboard/site-requisite",
        icon: ClipboardCheck,
      },
      {
        title: "Purchase Orders",
        url: "/dashboard/purchase-orders",
        icon: ShoppingCart,
      },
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
  };

  // Account administration is dev-only, so this group is appended at render time
  // rather than living in the static navGroups above.
  const groups = userData?.is_dev
    ? [
        ...navGroups,
        {
          label: "Administration",
          items: [
            { title: "Dev", url: "/dashboard/dev", icon: ShieldCheck },
          ],
        },
      ]
    : navGroups;

  return (
    <Sidebar collapsible="offcanvas" {...props}>
      <SidebarHeader className="p-3">
        {/* The lockup has dark lettering, so it sits on a light plate in both themes. */}
        <a
          href="https://www.modula.in/"
          target="_blank"
          rel="noopener noreferrer"
          aria-label="Visit Modula website"
          className="flex h-12 items-center rounded-lg border bg-card px-3 dark:bg-foreground"
        >
          <img
            src="/logo.png"
            alt="Modula, a JSW Enterprise"
            className="h-7 w-auto"
          />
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
