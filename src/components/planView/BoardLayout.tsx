import React from 'react';
import { useFocusMode } from '@/hooks/useFocusMode';

interface BoardLayoutProps {
    children: React.ReactNode;
    className?: string;
}

export const BoardLayout: React.FC<BoardLayoutProps> = ({ children, className = '' }) => {
    const { isFocusMode } = useFocusMode();
    return (
        <div className={`flex h-full min-h-0 flex-col ${isFocusMode ? '' : 'gap-3 p-3 sm:p-4'} ${className}`}>
            {children}
        </div>
    );
};
