import { useLocation, Link } from 'react-router-dom';
import {
  Breadcrumb,
  BreadcrumbItem,
  BreadcrumbLink,
  BreadcrumbList,
  BreadcrumbPage,
} from "@/components/ui/breadcrumb"

// Same plain names as the sidebar.
const LABELS: Record<string, string> = {
  dashboard: 'Home',
  workers: 'Installers',
  mappings: 'Who works where',
  roster: 'Weekly roster',
  bom: 'Past material orders',
  'site-requisite': 'Order materials',
  'site-grn': 'Materials received',
  'document-automation': 'Documents',
  'purchase-orders': 'Purchase orders',
}

export const BreadcrumbNav = () => {
  const location = useLocation();
  const pathnames = location.pathname.split('/').filter(x => x);
  
  const breadcrumbItems = pathnames.map((name, index) => {
    const routeTo = `/${pathnames.slice(0, index + 1).join('/')}`;
    const isLast = index === pathnames.length - 1;
    const displayName = /^\d+$/.test(name)
      ? `Job #${name}`
      : LABELS[name] ?? name.charAt(0).toUpperCase() + name.slice(1).replaceAll('-', ' ');

    if (isLast) {
      return (
        <BreadcrumbItem key={name}>
          <BreadcrumbPage>{displayName}</BreadcrumbPage>
        </BreadcrumbItem>
      );
    }

    return (
      <BreadcrumbItem key={name}>
        <BreadcrumbLink asChild>
          <Link to={routeTo}>{displayName}</Link>
        </BreadcrumbLink>
      </BreadcrumbItem>
    );
  });

  return (
    <Breadcrumb className="min-w-0 overflow-hidden">
      <BreadcrumbList className="flex-nowrap overflow-hidden">
        {breadcrumbItems}
      </BreadcrumbList>
    </Breadcrumb>
  );
};
