import * as React from "react";
import { usePersistence } from "@/hooks/usePersistence";
import { computeQliAggregate } from "@/lib/qol-scoring";

// Type for the QLI data
export type QLIData = {
  score: number;
  details: {
    totalResponses: number;
    favorableResponses: number;
    validResponses: number;
    rawScore: number;
  };
};

export function useQLI() {
  const [data, setData] = React.useState<QLIData | null>(null);
  const [loading, setLoading] = React.useState(true);
  const [error, setError] = React.useState<string | null>(null);
  const persistence = usePersistence();

  React.useEffect(() => {
    const calculateQLI = async () => {
      try {
        setLoading(true);
        // Prefer the server-computed aggregate: the metrics card only needs the
        // score, and raw per-user wellbeing answers must not be fetched just to
        // render it. Adapters that do not implement the aggregate (older mocks)
        // fall back to computing it locally from their own responses.
        const aggregate = persistence.getQolSurveyAggregate
          ? await persistence.getQolSurveyAggregate()
          : computeQliAggregate(await persistence.getAllQolSurveyResponses());

        if (!aggregate) {
          // No responses yet, return null data without error
          setData(null);
          setLoading(false);
          return;
        }

        setData({
          score: aggregate.score,
          details: {
            totalResponses: aggregate.totalResponses,
            favorableResponses: aggregate.favorableResponses,
            validResponses: aggregate.validResponses,
            rawScore: aggregate.rawScore,
          },
        });
      } catch (err) {
        setError(err instanceof Error ? err.message : "Failed to calculate Quality of Life Index data");
        console.error(err);
      } finally {
        setLoading(false);
      }
    };

    calculateQLI();

    const handleStorageChange = () => {
      calculateQLI();
    };

    window.addEventListener('storage', handleStorageChange);

    return () => {
      window.removeEventListener('storage', handleStorageChange);
    };
  }, [persistence]);

  return { data, loading, error };
}
