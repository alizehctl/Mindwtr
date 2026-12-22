import { TodoistApiClient } from './client';
import {
    mindwtrTaskToTodoistCreateInput,
    mindwtrTaskToTodoistUpdateInput,
    todoistProjectToMindwtr,
    todoistSectionToMindwtr,
    todoistTaskToMindwtr,
} from './mapper';
import type {
    MindwtrProject,
    MindwtrSection,
    MindwtrSnapshot,
    MindwtrTask,
    TodoistBackendConfig,
    TodoistEntityMapping,
    TodoistSyncAction,
    TodoistSyncResult,
    TodoistSyncState,
} from './types';

function emptyMapping(): TodoistEntityMapping {
    return { mindwtrToTodoist: {}, todoistToMindwtr: {} };
}

export function createEmptyTodoistSyncState(): TodoistSyncState {
    return {
        lastSyncedAt: null,
        tasks: emptyMapping(),
        projects: emptyMapping(),
        sections: emptyMapping(),
        taskSnapshots: {},
    };
}

function linkIds(mapping: TodoistEntityMapping, localId: string, remoteId: string): void {
    mapping.mindwtrToTodoist[localId] = remoteId;
    mapping.todoistToMindwtr[remoteId] = localId;
}

function cloneState(state: TodoistSyncState): TodoistSyncState {
    return {
        lastSyncedAt: state.lastSyncedAt,
        tasks: {
            mindwtrToTodoist: { ...state.tasks.mindwtrToTodoist },
            todoistToMindwtr: { ...state.tasks.todoistToMindwtr },
        },
        projects: {
            mindwtrToTodoist: { ...state.projects.mindwtrToTodoist },
            todoistToMindwtr: { ...state.projects.todoistToMindwtr },
        },
        sections: {
            mindwtrToTodoist: { ...state.sections.mindwtrToTodoist },
            todoistToMindwtr: { ...state.sections.todoistToMindwtr },
        },
        taskSnapshots: { ...state.taskSnapshots },
    };
}

function fingerprintTask(task: Pick<MindwtrTask, 'title' | 'status' | 'priority' | 'description' | 'dueDate' | 'startTime' | 'contexts' | 'tags'>): string {
    return JSON.stringify({
        title: task.title,
        status: task.status,
        priority: task.priority ?? 'low',
        description: task.description ?? '',
        dueDate: task.dueDate ?? '',
        startTime: task.startTime ?? '',
        contexts: [...task.contexts].sort(),
        tags: [...task.tags].sort(),
    });
}

function defaultIdGenerator(prefix: string): string {
    return `${prefix}_${Math.random().toString(36).slice(2, 10)}`;
}

export interface TodoistSyncAdapterOptions {
    config: TodoistBackendConfig;
    client?: TodoistApiClient;
    now?: () => string;
    generateId?: (prefix: string) => string;
}

/**
 * Bidirectional sync adapter that uses Todoist as a task backend for Mindwtr.
 *
 * Sync strategy (opinionated, explicit, reversible):
 * 1. Pull remote projects, sections, and active tasks from Todoist.
 * 2. Map non-inbox Todoist projects and sections into Mindwtr entities using
 *    persisted ID mappings.
 * 3. Merge tasks:
 *    - Remote-only tasks are pulled into Mindwtr.
 *    - Local-only non-deleted tasks are pushed to Todoist.
 *    - Linked tasks compare fingerprints against `state.taskSnapshots`; if the
 *      local copy changed since the last sync, push it to Todoist (respecting
 *      `done`/`archived` -> close, reopened -> reopen). Otherwise pull remote
 *      updates into Mindwtr.
 * 4. In `dryRun` mode, returns the planned `actions` without mutating Todoist.
 */
export class TodoistSyncAdapter {
    private readonly config: TodoistBackendConfig;
    private readonly client: TodoistApiClient;
    private readonly now: () => string;
    private readonly generateId: (prefix: string) => string;

    constructor(options: TodoistSyncAdapterOptions) {
        this.config = options.config;
        this.client =
            options.client ??
            new TodoistApiClient({
                apiToken: options.config.apiToken,
                baseUrl: options.config.baseUrl,
            });
        this.now = options.now ?? (() => new Date().toISOString());
        this.generateId = options.generateId ?? defaultIdGenerator;
    }

    async sync(
        local: MindwtrSnapshot,
        previousState: TodoistSyncState = createEmptyTodoistSyncState(),
    ): Promise<TodoistSyncResult> {
        const syncedAt = this.now();
        const dryRun = Boolean(this.config.dryRun);
        const state = cloneState(previousState);
        const actions: TodoistSyncAction[] = [];
        const warnings: string[] = [];

        const [remoteProjects, remoteSections, remoteTasks] = await Promise.all([
            this.client.listProjects(),
            this.client.listSections(),
            this.client.listTasks(),
        ]);

        const inboxProject = remoteProjects.find((p) => p.is_inbox_project);
        const inboxProjectId = inboxProject?.id;

        const nextProjects: MindwtrProject[] = local.projects.map((p) => ({ ...p }));
        const projectById = new Map(nextProjects.map((p) => [p.id, p]));

        // 1. Pull remote non-inbox projects
        for (const rp of remoteProjects) {
            if (rp.is_inbox_project) continue;
            const existingLocalId = state.projects.todoistToMindwtr[rp.id];
            if (existingLocalId && projectById.has(existingLocalId)) {
                const existing = projectById.get(existingLocalId)!;
                if (existing.title !== rp.name) {
                    existing.title = rp.name;
                    existing.updatedAt = syncedAt;
                    actions.push({
                        entity: 'project',
                        direction: 'pull',
                        operation: 'update',
                        localId: existingLocalId,
                        remoteId: rp.id,
                    });
                }
            } else {
                const localId = this.generateId('proj');
                const mapped = todoistProjectToMindwtr(rp, localId, syncedAt);
                nextProjects.push(mapped);
                projectById.set(localId, mapped);
                linkIds(state.projects, localId, rp.id);
                actions.push({
                    entity: 'project',
                    direction: 'pull',
                    operation: 'create',
                    localId,
                    remoteId: rp.id,
                });
            }
        }

        // 2. Pull remote sections
        const nextSections: MindwtrSection[] = local.sections.map((s) => ({ ...s }));
        const sectionById = new Map(nextSections.map((s) => [s.id, s]));

        for (const rs of remoteSections) {
            const localProjectId = state.projects.todoistToMindwtr[rs.project_id];
            if (!localProjectId) continue;

            const existingLocalId = state.sections.todoistToMindwtr[rs.id];
            if (existingLocalId && sectionById.has(existingLocalId)) {
                const existing = sectionById.get(existingLocalId)!;
                if (existing.title !== rs.name) {
                    existing.title = rs.name;
                    existing.updatedAt = syncedAt;
                    actions.push({
                        entity: 'section',
                        direction: 'pull',
                        operation: 'update',
                        localId: existingLocalId,
                        remoteId: rs.id,
                    });
                }
            } else {
                const localId = this.generateId('sec');
                const mapped = todoistSectionToMindwtr(rs, localId, localProjectId, syncedAt);
                nextSections.push(mapped);
                sectionById.set(localId, mapped);
                linkIds(state.sections, localId, rs.id);
                actions.push({
                    entity: 'section',
                    direction: 'pull',
                    operation: 'create',
                    localId,
                    remoteId: rs.id,
                });
            }
        }

        // 3. Reconcile tasks
        const nextTasks: MindwtrTask[] = local.tasks.map((t) => ({ ...t }));
        const taskById = new Map(nextTasks.map((t) => [t.id, t]));
        const remoteTaskById = new Map(remoteTasks.map((t) => [t.id, t]));

        // 3a. Pull / reconcile remote tasks
        for (const rt of remoteTasks) {
            const localProjectId = state.projects.todoistToMindwtr[rt.project_id];
            const localSectionId = rt.section_id
                ? state.sections.todoistToMindwtr[rt.section_id]
                : undefined;

            const existingLocalId = state.tasks.todoistToMindwtr[rt.id];
            if (!existingLocalId || !taskById.has(existingLocalId)) {
                const localId = this.generateId('task');
                const mapped = todoistTaskToMindwtr(rt, {
                    localId,
                    localProjectId,
                    localSectionId,
                    inboxProjectId,
                    config: this.config,
                    nowIso: syncedAt,
                });
                nextTasks.push(mapped);
                taskById.set(localId, mapped);
                linkIds(state.tasks, localId, rt.id);
                state.taskSnapshots[localId] = fingerprintTask(mapped);
                actions.push({
                    entity: 'task',
                    direction: 'pull',
                    operation: 'create',
                    localId,
                    remoteId: rt.id,
                });
                continue;
            }

            const localTask = taskById.get(existingLocalId)!;
            const localFingerprint = fingerprintTask(localTask);
            const lastSyncedFingerprint = state.taskSnapshots[existingLocalId];
            const localChanged = localFingerprint !== lastSyncedFingerprint;

            if (localTask.deletedAt) {
                actions.push({
                    entity: 'task',
                    direction: 'push',
                    operation: 'delete',
                    localId: localTask.id,
                    remoteId: rt.id,
                });
                if (!dryRun) {
                    await this.client.deleteTask(rt.id);
                    delete state.taskSnapshots[localTask.id];
                }
                continue;
            }

            if (localChanged) {
                if (localTask.status === 'done' || localTask.status === 'archived') {
                    actions.push({
                        entity: 'task',
                        direction: 'push',
                        operation: 'complete',
                        localId: localTask.id,
                        remoteId: rt.id,
                    });
                    if (!dryRun) {
                        await this.client.closeTask(rt.id);
                        state.taskSnapshots[localTask.id] = localFingerprint;
                    }
                } else {
                    const updateInput = mindwtrTaskToTodoistUpdateInput(localTask, this.config);
                    actions.push({
                        entity: 'task',
                        direction: 'push',
                        operation: 'update',
                        localId: localTask.id,
                        remoteId: rt.id,
                    });
                    if (!dryRun) {
                        await this.client.updateTask(rt.id, updateInput);
                        state.taskSnapshots[localTask.id] = localFingerprint;
                    }
                }
            } else {
                const pulled = todoistTaskToMindwtr(rt, {
                    localId: localTask.id,
                    localProjectId,
                    localSectionId,
                    inboxProjectId,
                    config: this.config,
                    nowIso: syncedAt,
                });
                const remoteFingerprint = fingerprintTask(pulled);
                if (remoteFingerprint !== localFingerprint) {
                    Object.assign(localTask, pulled);
                    state.taskSnapshots[localTask.id] = remoteFingerprint;
                    actions.push({
                        entity: 'task',
                        direction: 'pull',
                        operation: 'update',
                        localId: localTask.id,
                        remoteId: rt.id,
                    });
                }
            }
        }

        // 3b. Push local-only active tasks
        for (const lt of local.tasks) {
            if (lt.deletedAt) continue;
            const mappedRemoteId = state.tasks.mindwtrToTodoist[lt.id];
            if (mappedRemoteId && remoteTaskById.has(mappedRemoteId)) {
                continue;
            }
            if (mappedRemoteId && !remoteTaskById.has(mappedRemoteId)) {
                // Previously linked remote task is no longer active (completed or deleted in Todoist).
                if (lt.status !== 'done' && lt.status !== 'archived') {
                    const target = taskById.get(lt.id);
                    if (target) {
                        target.status = 'done';
                        target.completedAt = target.completedAt ?? syncedAt;
                        target.updatedAt = syncedAt;
                        state.taskSnapshots[target.id] = fingerprintTask(target);
                        actions.push({
                            entity: 'task',
                            direction: 'pull',
                            operation: 'complete',
                            localId: target.id,
                            remoteId: mappedRemoteId,
                            reason: 'Task no longer present in active Todoist tasks.',
                        });
                    }
                }
                continue;
            }

            if (lt.status === 'done' || lt.status === 'archived') {
                continue;
            }

            const remoteProjectId = lt.projectId
                ? state.projects.mindwtrToTodoist[lt.projectId] ?? inboxProjectId
                : inboxProjectId;
            const remoteSectionId = lt.sectionId
                ? state.sections.mindwtrToTodoist[lt.sectionId] ?? null
                : null;

            const createInput = mindwtrTaskToTodoistCreateInput(lt, {
                remoteProjectId,
                remoteSectionId,
                config: this.config,
            });

            actions.push({
                entity: 'task',
                direction: 'push',
                operation: 'create',
                localId: lt.id,
            });

            if (!dryRun) {
                const created = await this.client.createTask(createInput);
                linkIds(state.tasks, lt.id, created.id);
                state.taskSnapshots[lt.id] = fingerprintTask(lt);
            }
        }

        state.lastSyncedAt = syncedAt;

        if (dryRun && actions.some((a) => a.direction === 'push')) {
            warnings.push('Dry run enabled: push operations were simulated and not sent to Todoist.');
        }

        return {
            syncedAt,
            dryRun,
            snapshot: {
                tasks: nextTasks,
                projects: nextProjects,
                sections: nextSections,
            },
            state,
            actions,
            warnings,
        };
    }
}
