import { ArrowLeft } from 'lucide-react';
import { Navigate, useNavigate } from 'react-router-dom';
import { Button } from '@/components/ui/button';
import { PageHeader } from '@/components/PageHeader';
import { useRequisite } from '@/context/RequisiteContext';
import SiteRequisiteBucket from '@/pages/SiteRequisiteBucket';
import SiteRequisiteSubmit from '@/pages/SiteRequisiteSubmit';

const SiteRequisiteReview = () => {
    const navigate = useNavigate();
    const { state } = useRequisite();

    if (state.bucket.length === 0) {
        return <Navigate to="/dashboard/site-requisite" replace />;
    }

    return (
        <div className="mx-auto flex w-full max-w-6xl flex-col gap-5 sm:gap-6">
            <PageHeader
                title="Review site requisite"
                description="Complete each component and submit the request."
                actions={
                    <Button
                        type="button"
                        variant="ghost"
                        size="icon"
                        onClick={() => navigate('/dashboard/site-requisite')}
                        aria-label="Back to component selection"
                    >
                        <ArrowLeft className="h-5 w-5" />
                    </Button>
                }
            />

            <SiteRequisiteBucket />
            <SiteRequisiteSubmit />
        </div>
    );
};

export default SiteRequisiteReview;
