import { useTranslation } from 'react-i18next';
import { Select, SelectContent, SelectItem, SelectTrigger, SelectValue } from '@/components/ui/select';
import { cn } from '@/lib/utils';

const LANGUAGES = [
  { value: 'en', label: 'English', flag: '🇬🇧' },
  { value: 'fr', label: 'Français', flag: '🇫🇷' },
  { value: 'de', label: 'Deutsch', flag: '🇩🇪' },
];

interface LanguageSwitcherProps {
  triggerClassName?: string;
  showLabel?: boolean;
}

export const LanguageSwitcher = ({ triggerClassName, showLabel = false }: LanguageSwitcherProps) => {
  const { i18n } = useTranslation();
  const current = (i18n.resolvedLanguage ?? i18n.language ?? 'en').substring(0, 2);
  const currentLanguage = LANGUAGES.find(l => l.value === current);
  const currentFlag = currentLanguage?.flag ?? '🌐';

  return (
    <Select value={current} onValueChange={(lng) => i18n.changeLanguage(lng)}>
      <SelectTrigger className={cn('w-auto gap-1.5 h-9 px-2', triggerClassName)} aria-label="Language">
        <span className="text-base leading-none">{currentFlag}</span>
        {showLabel && <span className="text-sm">{currentLanguage?.label ?? 'Language'}</span>}
      </SelectTrigger>
      <SelectContent>
        {LANGUAGES.map((l) => (
          <SelectItem key={l.value} value={l.value}>
            <span className="mr-2">{l.flag}</span>
            {l.label}
          </SelectItem>
        ))}
      </SelectContent>
    </Select>
  );
};

export default LanguageSwitcher;
