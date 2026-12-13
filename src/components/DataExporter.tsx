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
import { CURRENT_SCHEMA_VERSION } from '@/lib/apply-imported-data';
import { areRankingResultsVisible, isVoteAnonymous, pokerResponseValueIsHidden, redactRankingSubmissionForBackup } from '@/lib/vote-ranking';
import { VoteEntity, VoteResponseEntity, VoteLoop, VoteModerator, VoteRankingSubmission, BoardSnapshot, BoardSnapshotType } from '@/lib/persistence-types';

const DataExporter: React.FC = () => {
  const { t } = useTranslation();
  const { allTasks: tasks } = useTasks();
  const { userId } = useUserSettings();
  const { scopeId, visibleScopes } = useScope();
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

      // Fetch Fertilization Board state
      const fertilizationBoardState = await adapter.getFertilizationBoardState(scopeId);

      // Fetch Dream Board state
      const dreamBoardState = await adapter.getDreamBoardState(scopeId);

      // Fetch Salary Board state
      const salaryBoardState = await adapter.getSalaryBoardState(scopeId);

      // Fetch sprint ceremony state
      const sprintState = await adapter.getSprintState(scopeId);

      // Per-user retrospective contributions live outside `sprintState`; include
      // them so a backup does not silently drop everyone's retro notes.
      const sprintRetroContributions = await adapter.getAllSprintRetroContributions(scopeId);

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

      // Fetch board snapshot history for both board types. A snapshot that
      // cannot be read is skipped with a warning instead of aborting the whole
      // export. When a board's history is only partially read, omit that board
      // type from the backup entirely: restore replaces a board's whole snapshot
      // history, so including a partial list would delete the snapshots that
      // failed to export (same class as `incompleteRankingVoteIds`). An absent
      // key leaves the stored history untouched on restore.
      const snapshotExportWarnings: string[] = [];
      const loadSnapshots = async (
        boardType: BoardSnapshotType,
      ): Promise<{ snapshots: BoardSnapshot[]; complete: boolean }> => {
        let summaries;
        try {
          summaries = await adapter.listBoardSnapshots(boardType, scopeId);
        } catch (error) {
          snapshotExportWarnings.push(`${boardType}: ${error instanceof Error ? error.message : String(error)}`);
          return { snapshots: [], complete: false };
        }
        const loaded = await Promise.all(
          summaries.map(async summary => {
            try {
              return await adapter.getBoardSnapshot(summary.id);
            } catch (error) {
              snapshotExportWarnings.push(
                `${boardType}/${summary.id}: ${error instanceof Error ? error.message : String(error)}`,
              );
              return null;
            }
          }),
        );
        const snapshots = loaded.filter((snapshot): snapshot is BoardSnapshot => snapshot !== null);
        return { snapshots, complete: snapshots.length === loaded.length };
      };

      const [dreamSnapshots, fertilizationSnapshots] = await Promise.all([
        loadSnapshots('dream'),
        loadSnapshots('fertilization'),
      ]);
      const boardSnapshots: { dream?: BoardSnapshot[]; fertilization?: BoardSnapshot[] } = {};
      if (dreamSnapshots.complete) boardSnapshots.dream = dreamSnapshots.snapshots;
      if (fertilizationSnapshots.complete) {
        boardSnapshots.fertilization = fertilizationSnapshots.snapshots;
      }

      if (snapshotExportWarnings.length > 0) {
        alert(
          `Warning: ${snapshotExportWarnings.length} board snapshot(s) could not be exported. Restore will leave the affected board's stored snapshot history untouched rather than deleting snapshots that are missing from this backup.\n${snapshotExportWarnings.join('\n')}`,
        );
      }

      // Boards, sprint state and board snapshots are stored per scope, but this
      // backup only captures the active scope's. Everything else (tasks,
      // circles, votes, frameworks, reminders) is workspace-wide. Say so instead
      // of letting a multi-scope user assume the file is a complete backup; the
      // recorded `boardScopeId` marks which scope the partial data belongs to.
      if (visibleScopes.length > 1) {
        alert(
          `Warning: this backup includes boards, sprint state and board snapshots only for the active scope. Other scopes' board/sprint data is not included. Export each scope separately if you need a complete backup of every scope.`,
        );
      }

      const exportData = {
        schemaVersion: CURRENT_SCHEMA_VERSION,
        tasks: allTasks,
        scheduledReminders: allReminders,
        qolSurveyResponses: allQolSurveyResponses,
        fertilizationBoard: fertilizationBoardState,
dreamBoard: dreamBoardState,
salaryBoard: salaryBoardState,
        sprintState,
        sprintRetroContributions,
        // Which scope the per-scope board/sprint/snapshot fields belong to. The
        // rest of the file is workspace-wide; a restore must not mistake this
        // partial board set for every scope.
        boardScopeId: scopeId,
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
        boardSnapshots,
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
