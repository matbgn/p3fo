import React, { useState } from 'react';
import { useTranslation } from 'react-i18next';
import { useTasks } from '@/hooks/useTasks';
import { Button } from '@/components/ui/button';
import { useReminderStore } from '@/hooks/useReminders';
import { useUserSettings } from '@/hooks/useUserSettings';
import { getPersistenceAdapter, getSelectedMode } from '@/lib/persistence-factory';
import { useScope } from '@/hooks/useScope';
import { convertEntitiesToTasks } from '@/lib/task-conversions';
import { getAllTemplates } from '@/lib/task-templates';
import { CURRENT_BACKUP_SCHEMA_VERSION, type ScopedBackupData } from '@/lib/apply-imported-data';
import { forEachWithConcurrency } from '@/lib/concurrency';
import { areRankingResultsVisible, isVoteAnonymous, pokerResponseValueIsHidden, redactRankingSubmissionForBackup } from '@/lib/vote-ranking';
import { VoteEntity, VoteResponseEntity, VoteLoop, VoteModerator, VoteRankingSubmission, BoardSnapshot, BoardSnapshotType } from '@/lib/persistence-types';
import { scopeBearingIds } from '@/lib/scope-tree';

const DataExporter: React.FC = () => {
  const { t } = useTranslation();
  const { allTasks: tasks } = useTasks();
  const { userId } = useUserSettings();
  const { scopeId, rootScopeId, visibleScopes } = useScope();
  const [isExporting, setIsExporting] = useState(false);

  const handleExport = async () => {
    try {
      setIsExporting(true);

      // Get persistence adapter to fetch current data
      const adapter = await getPersistenceAdapter();

      // Fetch ALL tasks from persistence (ignoring current user filter)
      const allTaskEntities = await adapter.listTasks();
      const allTasks = convertEntitiesToTasks(allTaskEntities);

      // Fetch app settings from persistence
      const appSettings = await adapter.getAppSettings();

      // Fetch ALL QoL survey responses from persistence (for all users)
      const allQolSurveyResponses = await adapter.getAllQolSurveyResponses() || {};

      // Fetch ALL user settings
      const allUserSettings = await adapter.listUsers();

      // Map app settings to export format
      const settingsToExport = {
        userWorkloadPercentage: appSettings.userWorkloadPercentage?.toString(),
        weeksComputation: appSettings.weeksComputation?.toString(),
        highImpactTaskGoal: appSettings.highImpactTaskGoal?.toString(),
        failureRateGoal: appSettings.failureRateGoal?.toString(),
        qliGoal: appSettings.qliGoal?.toString(),
        newCapabilitiesGoal: appSettings.newCapabilitiesGoal?.toString(),
        vacationLimitMultiplier: appSettings.vacationLimitMultiplier?.toString(),
        hourlyBalanceLimitUpper: appSettings.hourlyBalanceLimitUpper?.toString(),
        hourlyBalanceLimitLower: appSettings.hourlyBalanceLimitLower?.toString(),
        hoursToBeDoneByDay: appSettings.hoursToBeDoneByDay?.toString(),
        timezone: appSettings.timezone,
        country: appSettings.country,
        region: appSettings.region,
        splitTime: appSettings.splitTime?.toString(),
        cardAgingBaseDays: appSettings.cardAgingBaseDays?.toString(),
        disabledModules: appSettings.disabledModules,
        wipLimitPerUser: appSettings.wipLimitPerUser,
        categories: appSettings.categories,
        colorLabels: appSettings.colorLabels,
      };

      // Fetch ALL reminders
      const allReminders = await adapter.listReminders();

      // Fetch ALL circles
      const allCircles = await adapter.listCircles();

      // Fetch ALL frameworks
      const allFrameworks = await adapter.listFrameworks();

      // Fetch ALL votes from persistence
      const allVotes = await adapter.listVotes();

      // Fetch ALL pomodoro/focus sessions
      const allPomodoroSessions = await adapter.listPomodoroSessions();

      // Fetch vote responses, loops, moderators, and ranking ballots for each vote
      const allVoteResponses: VoteResponseEntity[] = [];
      const allVoteLoops: VoteLoop[] = [];
      const allVoteModerators: VoteModerator[] = [];
      const allVoteRankingSubmissions: VoteRankingSubmission[] = [];
      // The bulk ballot read withholds a hidden (OPEN) vote's ballots from
      // non-moderators, so a backup must present a moderator token or it would
      // silently omit those ballots. The same capability unlocks the
      // organizer-only RSVP fields (email, custom answers) that the public
      // results projection now strips; without it a restore would overwrite the
      // live values with the redacted copy. Reuse the active moderator tokens
      // that are already part of the export to keep the backup complete.
      const moderatorTokenByVote = new Map<string, string>();
      const unreadablePokerVotes: VoteEntity[] = [];
      for (const vote of allVotes) {
        const loops = await adapter.listVoteLoops(vote.id);
        allVoteLoops.push(...loops);
        const moderators = await adapter.listVoteModerators(vote.id);
        allVoteModerators.push(...moderators);
        const activeModerator = moderators.find(moderator => moderator.active && moderator.token);
        const moderatorToken = activeModerator?.token;
        if (moderatorToken) moderatorTokenByVote.set(vote.id, moderatorToken);
        const responses = await adapter.listVoteResponses(vote.id, moderatorToken);
        // An unrevealed poker round's estimates are stripped from the
        // non-moderator results projection. Importing those value-less rows would
        // replace the live estimates (the response import replaces every row for
        // a vote it contains), so leave such a vote out of the backup response
        // set and surface it instead of silently producing a destructive backup.
        // The browser adapter has no server-side strip, so this only applies to
        // the server-backed deployment; the hidden-ballot warning below does the
        // same gate.
        // A force-revealed proposal is readable even while the round is still
        // blind, so decide per response with the same rule the results
        // projection uses instead of the round-level flag.
        const pokerEstimatesUnreadable =
          getSelectedMode() === 'server-sql' &&
          !moderatorToken &&
          responses.some(response => pokerResponseValueIsHidden(vote, response));
        if (pokerEstimatesUnreadable) {
          unreadablePokerVotes.push(vote);
        } else {
          allVoteResponses.push(...responses);
        }
      }

      // Fetch ballots for every vote, not only those currently in
      // COMPARATIVE_PRIORITIZATION mode: restore replaces ballots for every
      // vote id in the backup, so omitting a vote here would permanently
      // delete its stored ballots on restore. Votes with no ballots return
      // an empty list. Ballots are the app's largest dataset, so fetch them
      // concurrently instead of one serial request per vote.
      const rankingsByVote = await Promise.all(
        allVotes.map(async vote => {
          const rankings = await adapter.listVoteRankingSubmissions(
            vote.id,
            userId,
            moderatorTokenByVote.get(vote.id),
          );
          // Never export the participant credential; restore reissues a fresh token.
          // Anonymous votes (including an absent flag) must also drop identities.
          const anonymous = isVoteAnonymous(vote.config);
          return rankings.map(item => redactRankingSubmissionForBackup(item, anonymous));
        }),
      );
      allVoteRankingSubmissions.push(...rankingsByVote.flat());

      // A hidden vote without any moderator token cannot be read by the backup
      // path, so its ballots are absent from the file. Surface that instead of
      // producing a silently incomplete backup that would lose data on restore.
      const unreadableRankingVotes = getSelectedMode() === 'server-sql'
        ? allVotes.filter(
            vote => !areRankingResultsVisible(vote) && !moderatorTokenByVote.has(vote.id),
          )
        : [];
      if (unreadableRankingVotes.length > 0) {
        alert(
          `Warning: ${unreadableRankingVotes.length} open vote(s) with hidden results have no moderator token, so their ballots may be missing from this backup. Assign a vote moderator or close/expose the results, then export again.`,
        );
      }

      // The unrevealed poker responses were intentionally left out of the file,
      // so a restore will not delete the live estimates; tell the user the backup
      // is incomplete instead of letting them assume it is a full snapshot.
      if (unreadablePokerVotes.length > 0) {
        alert(
          `Warning: ${unreadablePokerVotes.length} unrevealed poker vote(s) have no moderator token, so their estimates are not included in this backup. Assign a vote moderator or reveal the round, then export again.`,
        );
      }

      // Fetch task templates (workspace + user scopes, localStorage-backed)
      const taskTemplates = getAllTemplates();

      // Boards, sprint state, retro contributions and board snapshots are
      // stored per scope. Export every scope the caller can see so a single file
      // is a complete backup, keyed by scope id. The rest of the file (tasks,
      // circles, votes, frameworks, reminders) is workspace-wide.
      const exportScopes = Array.from(
        new Set([
          ...scopeBearingIds(visibleScopes, rootScopeId),
          scopeId,
          rootScopeId,
        ]),
      );
      const scopedData: Record<string, ScopedBackupData> = {};
      const scopedExportWarnings: string[] = [];
      const snapshotExportWarnings: string[] = [];

      // Fetch board snapshot history for both board types in one scope. A
      // snapshot that cannot be read is skipped with a warning instead of
      // aborting the whole export. When a board's history is only partially read
      // in a scope, omit that board type from that scope's backup: restore
      // replaces the scope's whole snapshot history, so including a partial list
      // would delete the snapshots that failed to export (same class as
      // `incompleteRankingVoteIds`). An absent key leaves the stored history
      // untouched on restore.
      const loadSnapshots = async (
        boardType: BoardSnapshotType,
        targetScope: string,
      ): Promise<{ snapshots: BoardSnapshot[]; complete: boolean }> => {
        try {
          const snapshots = await adapter.getBoardSnapshots(boardType, targetScope);
          return {
            snapshots: snapshots.map(snapshot => ({
              ...snapshot,
              scopeCircleId: snapshot.scopeCircleId ?? targetScope,
            })),
            complete: true,
          };
        } catch (error) {
          snapshotExportWarnings.push(
            `${targetScope}/${boardType}: ${error instanceof Error ? error.message : String(error)}`,
          );
          return { snapshots: [], complete: false };
        }
      };

      const loadScopedValue = async <T,>(
        label: string,
        loader: () => Promise<T>,
      ): Promise<T | undefined> => {
        try {
          return await loader();
        } catch (error) {
          scopedExportWarnings.push(
            `${label}: ${error instanceof Error ? error.message : String(error)}`,
          );
          return undefined;
        }
      };

      await forEachWithConcurrency(exportScopes, 4, async targetScope => {
        const scopeData: ScopedBackupData = {};

        const [
          fertilizationBoardState,
          dreamBoardState,
          salaryBoardState,
          sprintState,
          sprintRetroContributions,
        ] = await Promise.all([
          loadScopedValue(
            `${targetScope}/fertilizationBoard`,
            () => adapter.getFertilizationBoardState(targetScope),
          ),
          loadScopedValue(
            `${targetScope}/dreamBoard`,
            () => adapter.getDreamBoardState(targetScope),
          ),
          loadScopedValue(
            `${targetScope}/salaryBoard`,
            () => adapter.getSalaryBoardState(targetScope),
          ),
          loadScopedValue(
            `${targetScope}/sprintState`,
            () => adapter.getSprintState(targetScope),
          ),
          // Per-user retrospective contributions live outside `sprintState`;
          // include them so a backup does not silently drop everyone's notes.
          loadScopedValue(
            `${targetScope}/sprintRetroContributions`,
            () => adapter.getAllSprintRetroContributions(targetScope),
          ),
        ]);
        if (fertilizationBoardState !== undefined) scopeData.fertilizationBoard = fertilizationBoardState;
        if (dreamBoardState !== undefined) scopeData.dreamBoard = dreamBoardState;
        if (salaryBoardState !== undefined) scopeData.salaryBoard = salaryBoardState;
        if (sprintState !== undefined) scopeData.sprintState = sprintState;
        if (sprintRetroContributions !== undefined) {
          scopeData.sprintRetroContributions = sprintRetroContributions;
        }

        const [dreamSnapshots, fertilizationSnapshots] = await Promise.all([
          loadSnapshots('dream', targetScope),
          loadSnapshots('fertilization', targetScope),
        ]);
        const boardSnapshots: { dream?: BoardSnapshot[]; fertilization?: BoardSnapshot[] } = {};
        if (dreamSnapshots.complete) boardSnapshots.dream = dreamSnapshots.snapshots;
        if (fertilizationSnapshots.complete) {
          boardSnapshots.fertilization = fertilizationSnapshots.snapshots;
        }
        if (Object.keys(boardSnapshots).length > 0) {
          scopeData.boardSnapshots = boardSnapshots;
        }

        scopedData[targetScope] = scopeData;
      });

      if (snapshotExportWarnings.length > 0) {
        alert(
          `Warning: ${snapshotExportWarnings.length} board snapshot(s) could not be exported. Restore will leave the affected board's stored snapshot history untouched rather than deleting snapshots that are missing from this backup.\n${snapshotExportWarnings.join('\n')}`,
        );
      }

      if (scopedExportWarnings.length > 0) {
        alert(
          `Warning: ${scopedExportWarnings.length} scoped board/sprint item(s) could not be exported. Restore will leave the missing data untouched rather than deleting it.\n${scopedExportWarnings.join('\n')}`,
        );
      }

      const exportData = {
        schemaVersion: CURRENT_BACKUP_SCHEMA_VERSION,
        tasks: allTasks,
        scheduledReminders: allReminders,
        qolSurveyResponses: allQolSurveyResponses,
        scopedData,
        circles: allCircles,
        frameworks: allFrameworks,
        settings: settingsToExport,
        activeUserId: userId,
        allUserSettings,
        votes: allVotes,
        voteResponses: allVoteResponses,
        voteRankingSubmissions: allVoteRankingSubmissions,
        // Votes whose ballots could not be read are absent from this file, so
        // restore must not treat them as replaceable (that would delete stored
        // ballots the backup never contained).
        incompleteRankingVoteIds: unreadableRankingVotes.map(vote => vote.id),
        voteLoops: allVoteLoops,
        voteModerators: allVoteModerators,
        pomodoroSessions: allPomodoroSessions,
        taskTemplates,
      };

      const data = JSON.stringify(exportData, null, 2);

      const blob = new Blob([data], { type: 'application/json' });
      const url = URL.createObjectURL(blob);
      const a = document.createElement('a');
      a.href = url;
      a.download = 'p3fo-export.json';
      document.body.appendChild(a); // Append to body to ensure click works
      a.click();
      document.body.removeChild(a); // Remove after click

      // Delay revocation to ensure download starts
      setTimeout(() => {
        URL.revokeObjectURL(url);
      }, 100);


    } catch (error) {
      console.error('Error exporting data:', error);
      alert(`Failed to export data: ${error instanceof Error ? error.message : String(error)}`);
    } finally {
      setIsExporting(false);
    }
  };

  return (
    <Button onClick={handleExport} disabled={isExporting}>
      {isExporting ? t('data.exporting') : t('data.export')}
    </Button>
  );
};

export default DataExporter;
