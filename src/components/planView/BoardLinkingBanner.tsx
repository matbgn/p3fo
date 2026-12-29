import React from 'react';
import { useTranslation } from 'react-i18next';
import { Button } from '@/components/ui/button';
import { Link, X } from 'lucide-react';

interface BoardLinkingBannerProps {
    message: string;
    onCancel: () => void;
}

export const BoardLinkingBanner: React.FC<BoardLinkingBannerProps> = ({ message, onCancel }) => {
    const { t } = useTranslation();
    return (
        <div
            role="status"
            className="flex flex-wrap items-center justify-between gap-3 rounded-lg border border-blue-300 bg-blue-50 px-3 py-2.5 text-blue-900 dark:border-blue-700 dark:bg-blue-950/40 dark:text-blue-100"
        >
            <div className="flex min-w-0 items-center gap-2">
                <Link className="h-4 w-4 shrink-0 text-blue-600 dark:text-blue-300" aria-hidden="true" />
                <span className="text-sm font-medium">{message}</span>
            </div>
            <Button
                variant="outline"
                size="sm"
                onClick={onCancel}
                className="h-8 border-blue-300 bg-transparent text-blue-700 hover:bg-blue-100 hover:text-blue-800 dark:border-blue-600 dark:text-blue-200 dark:hover:bg-blue-900/50"
            >
                <X className="mr-1 h-4 w-4" /> {t('common.cancel')}
            </Button>
        </div>
    );
};
