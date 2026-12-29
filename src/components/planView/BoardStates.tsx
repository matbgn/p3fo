import React from 'react';
import { useTranslation } from 'react-i18next';
import { Button } from '@/components/ui/button';
import { Loader2 } from 'lucide-react';

interface BoardEmptySessionProps {
    title: string;
    description: string;
    actionLabel: string;
    onStart: () => void;
    icon: React.ReactNode;
}

export const BoardEmptySession: React.FC<BoardEmptySessionProps> = ({
    title,
    description,
    actionLabel,
    onStart,
    icon,
}) => (
    <div className="flex h-full w-full items-center justify-center p-6">
        <div className="flex max-w-md flex-col items-center gap-4 text-center">
            <div className="flex h-12 w-12 items-center justify-center rounded-full border bg-muted/50 text-muted-foreground">
                {icon}
            </div>
            <div className="space-y-1.5">
                <h1 className="text-xl font-semibold tracking-tight">{title}</h1>
                <p className="text-sm leading-relaxed text-muted-foreground">{description}</p>
            </div>
            <Button onClick={onStart}>{actionLabel}</Button>
        </div>
    </div>
);

export const BoardLoadingState: React.FC = () => {
    const { t } = useTranslation();
    return (
        <div className="flex h-full w-full items-center justify-center gap-2 text-sm text-muted-foreground">
            <Loader2 className="h-4 w-4 animate-spin" aria-hidden="true" />
            {t('common.loading')}
        </div>
    );
};
