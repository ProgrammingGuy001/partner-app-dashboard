import React from 'react';
import { Card, CardContent, CardHeader, CardTitle } from "@/components/ui/card";
import { Skeleton } from "@/components/ui/skeleton";

interface StatCardProps {
    title: string;
    value: number | string;
    description?: string;
    icon?: React.ReactNode;
    loading?: boolean;
}

export const StatCard: React.FC<StatCardProps> = ({ title, value, description, icon, loading = false }) => (
    <Card className="gap-3 overflow-hidden py-5 shadow-none sm:gap-3 sm:py-5">
        <CardHeader className="flex flex-row items-center justify-between space-y-0 px-5 sm:px-5">
            <CardTitle className="text-sm font-medium text-muted-foreground">{title}</CardTitle>
            {icon && React.isValidElement(icon) && React.cloneElement(icon as React.ReactElement<{ className?: string }>, { className: "h-4 w-4 text-muted-foreground" })}
        </CardHeader>
        <CardContent className="px-5 sm:px-5">
            {loading ? (
                <Skeleton className="h-8 w-20" />
            ) : (
                <>
                    <div className="font-mono text-3xl font-semibold tracking-tight tabular-nums text-foreground">
                        {typeof value === 'number' ? value.toLocaleString() : value}
                    </div>
                    {description && (
                        <p className="mt-2 text-xs text-muted-foreground">{description}</p>
                    )}
                </>
            )}
        </CardContent>
    </Card>
);
