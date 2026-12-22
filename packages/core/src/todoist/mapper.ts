import type {
    MindwtrProject,
    MindwtrSection,
    MindwtrTask,
    MindwtrTaskPriority,
    MindwtrTaskStatus,
    TodoistBackendConfig,
    TodoistCreateTaskInput,
    TodoistPriority,
    TodoistProject,
    TodoistSection,
    TodoistStatusLabels,
    TodoistTask,
    TodoistUpdateTaskInput,
} from './types';

/**
 * Opinionated default GTD label mapping for Todoist.
 *
 * Matches common GTD Todoist setups:
 * - Inbox project (or `Needs Processing`) -> Mindwtr `inbox`
 * - `Next Actions` label -> Mindwtr `next`
 * - `WAITING` label -> Mindwtr `waiting`
 * - `Backlog` label -> Mindwtr `someday`
 * - `Reference` label -> Mindwtr `reference`
 * - Completed in Todoist -> Mindwtr `done`
 */
export const DEFAULT_TODOIST_STATUS_LABELS: TodoistStatusLabels = {
    next: 'Next Actions',
    waiting: 'WAITING',
    someday: 'Backlog',
    reference: 'Reference',
    needsProcessing: 'Needs Processing',
};

export function createDefaultTodoistConfig(
    apiToken: string,
    overrides: Partial<Omit<TodoistBackendConfig, 'apiToken'>> = {},
): TodoistBackendConfig {
    return {
        apiToken,
        statusLabels: {
            ...DEFAULT_TODOIST_STATUS_LABELS,
            ...(overrides.statusLabels ?? {}),
        },
        contextLabelPrefix: overrides.contextLabelPrefix ?? '@',
        startDateMarkerPrefix: overrides.startDateMarkerPrefix ?? 'mindwtr:start=',
        defaultInboxUnlabeled: overrides.defaultInboxUnlabeled ?? true,
        baseUrl: overrides.baseUrl,
        dryRun: overrides.dryRun ?? false,
    };
}

// Todoist priority 4 = p1 (urgent), 3 = p2 (high), 2 = p3 (medium), 1 = p4 (low)
export function mapTodoistPriorityToMindwtr(priority: TodoistPriority): MindwtrTaskPriority {
    switch (priority) {
        case 4:
            return 'urgent';
        case 3:
            return 'high';
        case 2:
            return 'medium';
        case 1:
        default:
            return 'low';
    }
}

export function mapMindwtrPriorityToTodoist(priority?: MindwtrTaskPriority): TodoistPriority {
    switch (priority) {
        case 'urgent':
            return 4;
        case 'high':
            return 3;
        case 'medium':
            return 2;
        case 'low':
        default:
            return 1;
    }
}

function normalizeLabel(label: string): string {
    return label.trim().toLowerCase();
}

export function inferMindwtrStatusFromTodoist(
    task: Pick<TodoistTask, 'is_completed' | 'labels' | 'project_id'>,
    inboxProjectId: string | undefined,
    config: Pick<TodoistBackendConfig, 'statusLabels' | 'defaultInboxUnlabeled'>,
): MindwtrTaskStatus {
    if (task.is_completed) {
        return 'done';
    }

    const labelSet = new Set(task.labels.map(normalizeLabel));
    const { statusLabels } = config;

    if (labelSet.has(normalizeLabel(statusLabels.needsProcessing))) return 'inbox';
    if (labelSet.has(normalizeLabel(statusLabels.waiting))) return 'waiting';
    if (labelSet.has(normalizeLabel(statusLabels.someday))) return 'someday';
    if (labelSet.has(normalizeLabel(statusLabels.reference))) return 'reference';
    if (labelSet.has(normalizeLabel(statusLabels.next))) return 'next';

    if (config.defaultInboxUnlabeled && inboxProjectId && task.project_id === inboxProjectId) {
        return 'inbox';
    }

    return 'next';
}

export function getStatusLabelForMindwtr(
    status: MindwtrTaskStatus,
    statusLabels: TodoistStatusLabels,
): string | null {
    switch (status) {
        case 'next':
            return statusLabels.next;
        case 'waiting':
            return statusLabels.waiting;
        case 'someday':
            return statusLabels.someday;
        case 'reference':
            return statusLabels.reference;
        case 'inbox':
            return statusLabels.needsProcessing;
        case 'done':
        case 'archived':
        default:
            return null;
    }
}

export function extractStartTimeFromDescription(
    description: string,
    markerPrefix: string,
): { startTime?: string; cleanDescription: string } {
    const lines = description.split(/\r?\n/);
    let startTime: string | undefined;
    const remaining: string[] = [];

    for (const line of lines) {
        const trimmed = line.trim();
        if (trimmed.startsWith(markerPrefix) && !startTime) {
            const value = trimmed.slice(markerPrefix.length).trim();
            if (value) {
                startTime = value;
                continue;
            }
        }
        remaining.push(line);
    }

    return {
        startTime,
        cleanDescription: remaining.join('\n').trim(),
    };
}

export function embedStartTimeInDescription(
    description: string | undefined,
    startTime: string | undefined,
    markerPrefix: string,
): string {
    const { cleanDescription } = extractStartTimeFromDescription(description ?? '', markerPrefix);
    if (!startTime) {
        return cleanDescription;
    }
    return cleanDescription
        ? `${cleanDescription}\n${markerPrefix}${startTime}`
        : `${markerPrefix}${startTime}`;
}

export function todoistProjectToMindwtr(
    project: TodoistProject,
    localId: string,
    nowIso: string,
): MindwtrProject {
    return {
        id: localId,
        title: project.name,
        color: project.color,
        isFavorite: Boolean(project.is_favorite),
        status: 'active',
        createdAt: nowIso,
        updatedAt: nowIso,
    };
}

export function todoistSectionToMindwtr(
    section: TodoistSection,
    localId: string,
    localProjectId: string,
    nowIso: string,
): MindwtrSection {
    return {
        id: localId,
        projectId: localProjectId,
        title: section.name,
        order: section.order,
        createdAt: nowIso,
        updatedAt: nowIso,
    };
}

export function todoistTaskToMindwtr(
    task: TodoistTask,
    options: {
        localId: string;
        localProjectId?: string;
        localSectionId?: string;
        inboxProjectId?: string;
        config: TodoistBackendConfig;
        nowIso: string;
    },
): MindwtrTask {
    const { localId, localProjectId, localSectionId, inboxProjectId, config, nowIso } = options;
    const statusLabelKeys = new Set(
        Object.values(config.statusLabels).map(normalizeLabel),
    );
    const contexts: string[] = [];
    const tags: string[] = [];

    for (const rawLabel of task.labels) {
        const label = rawLabel.trim();
        if (!label) continue;
        if (statusLabelKeys.has(normalizeLabel(label))) continue;

        if (config.contextLabelPrefix && label.startsWith(config.contextLabelPrefix)) {
            contexts.push(label);
        } else {
            tags.push(label);
        }
    }

    const { startTime, cleanDescription } = extractStartTimeFromDescription(
        task.description ?? '',
        config.startDateMarkerPrefix,
    );

    const dueDate = task.due?.datetime ?? task.due?.date;

    return {
        id: localId,
        title: task.content,
        status: inferMindwtrStatusFromTodoist(task, inboxProjectId, config),
        priority: mapTodoistPriorityToMindwtr(task.priority),
        description: cleanDescription || undefined,
        projectId: localProjectId,
        sectionId: localSectionId,
        contexts,
        tags,
        dueDate: dueDate || undefined,
        startTime,
        createdAt: task.created_at || nowIso,
        updatedAt: nowIso,
        completedAt: task.is_completed ? nowIso : undefined,
    };
}

export function buildTodoistLabelsForMindwtrTask(
    task: Pick<MindwtrTask, 'status' | 'contexts' | 'tags'>,
    config: TodoistBackendConfig,
): string[] {
    const result = new Set<string>();
    const statusLabelKeys = new Set(
        Object.values(config.statusLabels).map(normalizeLabel),
    );

    const statusLabel = getStatusLabelForMindwtr(task.status, config.statusLabels);
    if (statusLabel) {
        result.add(statusLabel);
    }

    for (const ctx of task.contexts) {
        const trimmed = ctx.trim();
        if (!trimmed || statusLabelKeys.has(normalizeLabel(trimmed))) continue;
        const normalized =
            config.contextLabelPrefix && !trimmed.startsWith(config.contextLabelPrefix)
                ? `${config.contextLabelPrefix}${trimmed}`
                : trimmed;
        result.add(normalized);
    }

    for (const tag of task.tags) {
        const trimmed = tag.trim();
        if (!trimmed || statusLabelKeys.has(normalizeLabel(trimmed))) continue;
        result.add(trimmed);
    }

    return Array.from(result);
}

export function mindwtrTaskToTodoistCreateInput(
    task: MindwtrTask,
    options: {
        remoteProjectId?: string;
        remoteSectionId?: string | null;
        remoteParentId?: string | null;
        config: TodoistBackendConfig;
    },
): TodoistCreateTaskInput {
    const { remoteProjectId, remoteSectionId, remoteParentId, config } = options;
    const isDatetime = Boolean(task.dueDate && task.dueDate.includes('T'));

    return {
        content: task.title,
        description: embedStartTimeInDescription(
            task.description,
            task.startTime,
            config.startDateMarkerPrefix,
        ),
        project_id: remoteProjectId,
        section_id: remoteSectionId ?? null,
        parent_id: remoteParentId ?? null,
        labels: buildTodoistLabelsForMindwtrTask(task, config),
        priority: mapMindwtrPriorityToTodoist(task.priority),
        ...(task.dueDate
            ? isDatetime
                ? { due_datetime: task.dueDate }
                : { due_date: task.dueDate }
            : {}),
    };
}

export function mindwtrTaskToTodoistUpdateInput(
    task: MindwtrTask,
    config: TodoistBackendConfig,
): TodoistUpdateTaskInput {
    const isDatetime = Boolean(task.dueDate && task.dueDate.includes('T'));

    return {
        content: task.title,
        description: embedStartTimeInDescription(
            task.description,
            task.startTime,
            config.startDateMarkerPrefix,
        ),
        labels: buildTodoistLabelsForMindwtrTask(task, config),
        priority: mapMindwtrPriorityToTodoist(task.priority),
        ...(task.dueDate
            ? isDatetime
                ? { due_datetime: task.dueDate, due_date: null }
                : { due_date: task.dueDate, due_datetime: null }
            : { due_date: null, due_datetime: null }),
    };
}
