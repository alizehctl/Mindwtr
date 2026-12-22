import { describe, expect, it } from 'bun:test';
import {
    TodoistApiClient,
    TodoistAuthError,
    TodoistRateLimitError,
    TodoistSyncAdapter,
    buildTodoistLabelsForMindwtrTask,
    createDefaultTodoistConfig,
    createEmptyTodoistSyncState,
    extractStartTimeFromDescription,
    inferMindwtrStatusFromTodoist,
    mapMindwtrPriorityToTodoist,
    mapTodoistPriorityToMindwtr,
    mindwtrTaskToTodoistCreateInput,
    todoistTaskToMindwtr,
} from './index';
import type { MindwtrSnapshot, TodoistProject, TodoistSection, TodoistTask } from './types';

const NOW = '2026-12-22T18:00:00.000Z';

describe('todoist mapper', () => {
    const config = createDefaultTodoistConfig('test-token');

    it('maps priorities bidirectionally', () => {
        expect(mapTodoistPriorityToMindwtr(4)).toBe('urgent');
        expect(mapTodoistPriorityToMindwtr(3)).toBe('high');
        expect(mapTodoistPriorityToMindwtr(2)).toBe('medium');
        expect(mapTodoistPriorityToMindwtr(1)).toBe('low');

        expect(mapMindwtrPriorityToTodoist('urgent')).toBe(4);
        expect(mapMindwtrPriorityToTodoist('high')).toBe(3);
        expect(mapMindwtrPriorityToTodoist('medium')).toBe(2);
        expect(mapMindwtrPriorityToTodoist('low')).toBe(1);
    });

    it('infers Mindwtr status from Todoist labels and inbox', () => {
        expect(
            inferMindwtrStatusFromTodoist(
                { is_completed: true, labels: ['Next Actions'], project_id: 'p1' },
                'inbox',
                config,
            ),
        ).toBe('done');
        expect(
            inferMindwtrStatusFromTodoist(
                { is_completed: false, labels: ['WAITING'], project_id: 'p1' },
                'inbox',
                config,
            ),
        ).toBe('waiting');
        expect(
            inferMindwtrStatusFromTodoist(
                { is_completed: false, labels: ['Backlog'], project_id: 'p1' },
                'inbox',
                config,
            ),
        ).toBe('someday');
        expect(
            inferMindwtrStatusFromTodoist(
                { is_completed: false, labels: [], project_id: 'inbox' },
                'inbox',
                config,
            ),
        ).toBe('inbox');
        expect(
            inferMindwtrStatusFromTodoist(
                { is_completed: false, labels: [], project_id: 'p1' },
                'inbox',
                config,
            ),
        ).toBe('next');
    });

    it('round-trips startTime metadata in task description', () => {
        const extracted = extractStartTimeFromDescription(
            'Notes line\nmindwtr:start=2026-12-25',
            config.startDateMarkerPrefix,
        );
        expect(extracted.startTime).toBe('2026-12-25');
        expect(extracted.cleanDescription).toBe('Notes line');
    });

    it('separates status labels, contexts, and tags when mapping a task', () => {
        const todoistTask: TodoistTask = {
            id: 't-1',
            project_id: 'p-1',
            section_id: null,
            parent_id: null,
            content: 'Draft proposal',
            description: 'Include timeline\nmindwtr:start=2026-12-24',
            is_completed: false,
            labels: ['Next Actions', '@computer', 'est-25'],
            priority: 3,
            due: { date: '2026-12-28', string: 'Dec 28' },
            order: 1,
            created_at: NOW,
        };

        const mapped = todoistTaskToMindwtr(todoistTask, {
            localId: 'local-1',
            localProjectId: 'proj-1',
            config,
            nowIso: NOW,
        });

        expect(mapped.status).toBe('next');
        expect(mapped.priority).toBe('high');
        expect(mapped.contexts).toEqual(['@computer']);
        expect(mapped.tags).toEqual(['est-25']);
        expect(mapped.dueDate).toBe('2026-12-28');
        expect(mapped.startTime).toBe('2026-12-24');
        expect(mapped.description).toBe('Include timeline');

        const rebuilt = mindwtrTaskToTodoistCreateInput(mapped, {
            remoteProjectId: 'p-1',
            config,
        });
        expect(rebuilt.labels).toEqual(['Next Actions', '@computer', 'est-25']);
        expect(rebuilt.priority).toBe(3);
        expect(rebuilt.due_date).toBe('2026-12-28');
        expect(rebuilt.description).toBe('Include timeline\nmindwtr:start=2026-12-24');
    });

    it('prefixes bare contexts when pushing to Todoist', () => {
        const labels = buildTodoistLabelsForMindwtrTask(
            { status: 'waiting', contexts: ['email'], tags: ['week'] },
            config,
        );
        expect(labels).toEqual(['WAITING', '@email', 'week']);
    });
});

describe('TodoistApiClient', () => {
    it('throws TodoistAuthError on 401', async () => {
        const client = new TodoistApiClient({
            apiToken: 'bad-token',
            fetchImpl: async () => new Response('Unauthorized', { status: 401 }),
        });

        await expect(client.listProjects()).rejects.toBeInstanceOf(TodoistAuthError);
    });

    it('retries 429 and eventually throws TodoistRateLimitError', async () => {
        let calls = 0;
        const client = new TodoistApiClient(
            {
                apiToken: 'tok',
                maxRetries: 1,
                retryBaseDelayMs: 1,
                fetchImpl: async () => {
                    calls += 1;
                    return new Response('Too many requests', { status: 429 });
                },
            },
            async () => {},
        );

        await expect(client.listTasks()).rejects.toBeInstanceOf(TodoistRateLimitError);
        expect(calls).toBe(2);
    });
});

describe('TodoistSyncAdapter', () => {
    it('pulls remote projects, sections, and tasks and pushes local-only tasks', async () => {
        const projects: TodoistProject[] = [
            { id: 'inbox', name: 'Inbox', is_inbox_project: true },
            { id: 'p-1', name: 'Work' },
        ];
        const sections: TodoistSection[] = [
            { id: 's-1', project_id: 'p-1', name: 'Active', order: 1 },
        ];
        const tasks: TodoistTask[] = [
            {
                id: 'rt-1',
                project_id: 'p-1',
                section_id: 's-1',
                parent_id: null,
                content: 'Review PR',
                description: '',
                is_completed: false,
                labels: ['Next Actions'],
                priority: 2,
                due: null,
                order: 1,
                created_at: NOW,
            },
        ];

        const created: TodoistTask[] = [];
        const fakeClient = {
            listProjects: async () => projects,
            listSections: async () => sections,
            listTasks: async () => tasks,
            createTask: async (input: { content: string; project_id?: string; labels?: string[]; priority?: 1 | 2 | 3 | 4 }) => {
                const task: TodoistTask = {
                    id: 'rt-created-1',
                    project_id: input.project_id ?? 'inbox',
                    section_id: null,
                    parent_id: null,
                    content: input.content,
                    description: '',
                    is_completed: false,
                    labels: input.labels ?? [],
                    priority: input.priority ?? 1,
                    due: null,
                    order: 2,
                    created_at: NOW,
                };
                created.push(task);
                return task;
            },
            updateTask: async () => tasks[0],
            closeTask: async () => {},
            deleteTask: async () => {},
        } as unknown as TodoistApiClient;

        let seq = 0;
        const adapter = new TodoistSyncAdapter({
            config: createDefaultTodoistConfig('test-token'),
            client: fakeClient,
            now: () => NOW,
            generateId: (prefix) => `${prefix}-${++seq}`,
        });

        const local: MindwtrSnapshot = {
            projects: [],
            sections: [],
            tasks: [
                {
                    id: 'lt-1',
                    title: 'Buy milk',
                    status: 'inbox',
                    contexts: [],
                    tags: [],
                    createdAt: NOW,
                    updatedAt: NOW,
                },
            ],
        };

        const result = await adapter.sync(local, createEmptyTodoistSyncState());

        expect(result.snapshot.projects).toHaveLength(1);
        expect(result.snapshot.sections).toHaveLength(1);
        expect(result.snapshot.tasks).toHaveLength(2);
        expect(created).toHaveLength(1);
        expect(created[0].content).toBe('Buy milk');
        expect(result.state.tasks.mindwtrToTodoist['lt-1']).toBe('rt-created-1');
    });

    it('supports dryRun without sending mutations', async () => {
        let createCalled = false;
        const fakeClient = {
            listProjects: async () => [{ id: 'inbox', name: 'Inbox', is_inbox_project: true }],
            listSections: async () => [],
            listTasks: async () => [],
            createTask: async () => {
                createCalled = true;
                throw new Error('should not be called in dryRun');
            },
        } as unknown as TodoistApiClient;

        const adapter = new TodoistSyncAdapter({
            config: createDefaultTodoistConfig('test-token', { dryRun: true }),
            client: fakeClient,
            now: () => NOW,
        });

        const result = await adapter.sync({
            projects: [],
            sections: [],
            tasks: [
                {
                    id: 'lt-1',
                    title: 'Test dry run',
                    status: 'next',
                    contexts: [],
                    tags: [],
                    createdAt: NOW,
                    updatedAt: NOW,
                },
            ],
        });

        expect(createCalled).toBe(false);
        expect(result.dryRun).toBe(true);
        expect(result.warnings).toHaveLength(1);
        expect(result.actions).toHaveLength(1);
        expect(result.actions[0].operation).toBe('create');
    });
});
