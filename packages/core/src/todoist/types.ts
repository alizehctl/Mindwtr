/**
 * Types for the opinionated Todoist task backend for Mindwtr.
 *
 * These interfaces mirror the subset of Mindwtr's core GTD model
 * (`packages/core/src/types.ts`) needed by the Todoist backend so this module
 * compiles cleanly in isolation and can be wired directly into Mindwtr's sync
 * pipeline without coupling to unexported internal helpers.
 */

export type MindwtrTaskStatus =
    | 'inbox'
    | 'next'
    | 'waiting'
    | 'someday'
    | 'reference'
    | 'done'
    | 'archived';

export type MindwtrTaskPriority = 'low' | 'medium' | 'high' | 'urgent';

export interface MindwtrChecklistItem {
    id: string;
    title: string;
    isCompleted: boolean;
}

export interface MindwtrTask {
    id: string;
    title: string;
    status: MindwtrTaskStatus;
    priority?: MindwtrTaskPriority;
    description?: string;
    projectId?: string;
    sectionId?: string;
    contexts: string[];
    tags: string[];
    dueDate?: string;
    startTime?: string;
    createdAt: string;
    updatedAt: string;
    completedAt?: string;
    deletedAt?: string;
    checklist?: MindwtrChecklistItem[];
}

export interface MindwtrProject {
    id: string;
    title: string;
    color?: string;
    isFavorite?: boolean;
    status: 'active' | 'someday' | 'waiting' | 'archived';
    createdAt: string;
    updatedAt: string;
    deletedAt?: string;
}

export interface MindwtrSection {
    id: string;
    projectId: string;
    title: string;
    order?: number;
    createdAt: string;
    updatedAt: string;
    deletedAt?: string;
}

export interface MindwtrSnapshot {
    tasks: MindwtrTask[];
    projects: MindwtrProject[];
    sections: MindwtrSection[];
}

// ---------------------------------------------------------------------------
// Todoist REST v2 DTOs
// ---------------------------------------------------------------------------

export type TodoistPriority = 1 | 2 | 3 | 4; // 4 = urgent (p1 in UI), 1 = normal (p4 in UI)

export interface TodoistDue {
    date: string; // YYYY-MM-DD or RFC3339
    string: string;
    datetime?: string | null;
    timezone?: string | null;
    is_recurring?: boolean;
    lang?: string;
}

export interface TodoistTask {
    id: string;
    project_id: string;
    section_id: string | null;
    parent_id: string | null;
    content: string;
    description: string;
    is_completed: boolean;
    labels: string[];
    priority: TodoistPriority;
    due: TodoistDue | null;
    order: number;
    created_at: string;
    url?: string;
}

export interface TodoistProject {
    id: string;
    name: string;
    color?: string;
    is_favorite?: boolean;
    is_inbox_project?: boolean;
    parent_id?: string | null;
    order?: number;
    view_style?: 'list' | 'board' | 'calendar';
}

export interface TodoistSection {
    id: string;
    project_id: string;
    name: string;
    order: number;
}

export interface TodoistLabel {
    id: string;
    name: string;
    color?: string;
    order?: number;
    is_favorite?: boolean;
}

export interface TodoistCreateTaskInput {
    content: string;
    description?: string;
    project_id?: string;
    section_id?: string | null;
    parent_id?: string | null;
    labels?: string[];
    priority?: TodoistPriority;
    due_date?: string;
    due_datetime?: string;
    due_string?: string;
}

export interface TodoistUpdateTaskInput {
    content?: string;
    description?: string;
    labels?: string[];
    priority?: TodoistPriority;
    due_date?: string | null;
    due_datetime?: string | null;
    due_string?: string | null;
}

// ---------------------------------------------------------------------------
// Opinionated Backend Configuration & Sync State
// ---------------------------------------------------------------------------

export interface TodoistStatusLabels {
    next: string;
    waiting: string;
    someday: string;
    reference: string;
    needsProcessing: string;
}

export interface TodoistBackendConfig {
    /** Todoist personal API token (never log or persist in plaintext sync files). */
    apiToken: string;
    /** Base URL for the Todoist REST API (defaults to v2). */
    baseUrl?: string;
    /** Labels representing Mindwtr GTD statuses inside Todoist. */
    statusLabels: TodoistStatusLabels;
    /** Prefix for Mindwtr contexts mapped to Todoist labels (e.g. "@" or "ctx:"). */
    contextLabelPrefix: string;
    /** Prefix for Mindwtr start dates stored in Todoist task descriptions. */
    startDateMarkerPrefix: string;
    /** If true, tasks without a status label in the Todoist Inbox map to 'inbox'. */
    defaultInboxUnlabeled: boolean;
    /** If true, push operations are simulated and returned in the sync report without mutating Todoist. */
    dryRun?: boolean;
}

export interface TodoistEntityMapping {
    mindwtrToTodoist: Record<string, string>;
    todoistToMindwtr: Record<string, string>;
}

export interface TodoistSyncState {
    lastSyncedAt: string | null;
    tasks: TodoistEntityMapping;
    projects: TodoistEntityMapping;
    sections: TodoistEntityMapping;
    /** Last observed Todoist content hash per Mindwtr task ID for conflict detection. */
    taskSnapshots: Record<string, string>;
}

export interface TodoistSyncAction {
    entity: 'task' | 'project' | 'section';
    direction: 'pull' | 'push';
    operation: 'create' | 'update' | 'complete' | 'reopen' | 'delete' | 'skip';
    localId?: string;
    remoteId?: string;
    reason?: string;
}

export interface TodoistSyncResult {
    syncedAt: string;
    dryRun: boolean;
    snapshot: MindwtrSnapshot;
    state: TodoistSyncState;
    actions: TodoistSyncAction[];
    warnings: string[];
}
