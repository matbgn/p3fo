import React from 'react';
import { Slider } from "@/components/ui/slider";
import { useViewDisplay } from "@/hooks/useView";
import { COMPACTNESS_ULTRA, COMPACTNESS_FULL } from "@/context/ViewContextDefinition";
import { cn } from '@/lib/utils';

interface CompactnessSelectorProps {
    className?: string;
    variant?: 'slider' | 'segmented';
}

const LEVELS = [
    { value: COMPACTNESS_ULTRA, label: 'SM' },
    { value: 1, label: 'M' },
    { value: COMPACTNESS_FULL, label: 'XL' },
];

export const CompactnessSelector: React.FC<CompactnessSelectorProps> = ({ className, variant = 'slider' }) => {
    const { cardCompactness, setCardCompactness } = useViewDisplay();

    const handleChange = (value: number[]) => {
        setCardCompactness(value[0]);
    };

    if (variant === 'segmented') {
        return (
            <div
                role="group"
                aria-label="Card density"
                className={cn("flex w-full rounded-md bg-muted p-0.5", className)}
            >
                {LEVELS.map((level) => {
                    const isActive = cardCompactness === level.value;
                    return (
                        <button
                            key={level.value}
                            type="button"
                            aria-pressed={isActive}
                            onClick={() => setCardCompactness(level.value)}
                            className={cn(
                                "flex-1 h-11 rounded-sm text-xs font-medium transition-colors",
                                isActive
                                    ? "bg-background text-foreground shadow-sm"
                                    : "text-muted-foreground hover:text-foreground"
                            )}
                        >
                            {level.label}
                        </button>
                    );
                })}
            </div>
        );
    }

    return (
        <div role="group" aria-label="Card density" className={cn("flex items-center gap-1.5 w-20 lg:w-24", className)}>
            <span className={`text-[11px] font-medium ${cardCompactness === COMPACTNESS_ULTRA ? "text-primary" : "text-muted-foreground"}`}>SM</span>
            <Slider
                defaultValue={[COMPACTNESS_FULL]}
                value={[cardCompactness]}
                min={0}
                max={2}
                step={1}
                onValueChange={handleChange}
                className="flex-1"
            />
            <span className={`text-[11px] font-medium ${cardCompactness === COMPACTNESS_FULL ? "text-primary" : "text-muted-foreground"}`}>XL</span>
        </div>
    );
};
