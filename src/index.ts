import { McpServer, ResourceTemplate } from "@modelcontextprotocol/sdk/server/mcp.js";
import { StdioServerTransport } from "@modelcontextprotocol/sdk/server/stdio.js";
import { z } from "zod";
import fetch from "node-fetch";
import { JSDOM } from "jsdom";
import { createWriteStream, existsSync, mkdirSync, readFileSync, renameSync, statSync, unlinkSync } from "node:fs";
import { homedir } from "node:os";
import path from "node:path";
import { pipeline } from "node:stream/promises";

// Create the MCP server
const server = new McpServer({
  name: "Canvas-Assignment-Assistant",
  version: "1.0.0",
  capabilities: {
    resources: {},
    tools: {},
  }
});

// Load credentials from environment variables
let canvasApiToken: string | null = process.env.CANVAS_API_TOKEN || null;
let canvasDomain: string | null = process.env.CANVAS_DOMAIN || null;

// Define interfaces for API responses
interface CanvasUser {
  id: number;
  name: string;
  email: string;
}

interface CanvasCourse {
  id: number;
  name: string;
  term?: {
    name: string;
  };
}

interface CanvasAssignment {
  id: number;
  name: string;
  description: string | null;
  due_at: string | null;
  points_possible: number;
  submission_types: string[];
  allowed_extensions: string[] | null;
  allowed_attempts: number | null;
  grading_type: string;
  lock_at: string | null;
  unlock_at: string | null;
  has_group_assignment: boolean;
  group_category_id: number | null;
  peer_reviews: boolean;
  word_count: number | null;
  external_tool_tag_attributes?: {
    url: string;
    new_tab: boolean;
  };
  rubric: Array<{
    id: string;
    points: number;
    description: string;
    long_description: string | null;
  }> | null;
  use_rubric_for_grading: boolean;
  published: boolean;
  only_visible_to_overrides: boolean;
  locked_for_user: boolean;
  lock_explanation: string | null;
  turnitin_enabled: boolean;
  vericite_enabled: boolean;
  submission_draft_status?: string;
  annotatable_attachment_id?: number;
  anonymize_students: boolean;
  require_lockdown_browser: boolean;
}

// Base URL for Canvas API
const getBaseUrl = () => {
  if (!canvasDomain) {
    throw new Error("Canvas domain not set. Please check CANVAS_DOMAIN environment variable.");
  }
  return `https://${canvasDomain}/api/v1`;
};

// Helper function for API requests with proper typing
async function canvasApiRequest<T>(path: string, method = 'GET', body?: any): Promise<T> {
  if (!canvasApiToken) {
    throw new Error("Canvas API token not set. Please check CANVAS_API_TOKEN environment variable.");
  }

  const url = `${getBaseUrl()}${path}`;
  const response = await fetch(url, {
    method,
    headers: {
      'Authorization': `Bearer ${canvasApiToken}`,
      'Content-Type': 'application/json',
    },
    body: body ? JSON.stringify(body) : undefined,
  });

  if (!response.ok) {
    const error = await response.text();
    throw new Error(`Canvas API error: ${response.status} - ${error}`);
  }

  return response.json() as Promise<T>;
}

// Parse HTML to plain text with better handling of special characters
function htmlToPlainText(html: string | null): string {
  if (!html) return '';
  const dom = new JSDOM(html);
  // Preserve line breaks and spacing in text content
  return dom.window.document.body.textContent?.replace(/\$(\d+)/g, '\\$$$1') || '';
}

// Helper function for safer HTML to Markdown conversion
function convertHtmlToMarkdown(html: string): string {
  const dom = new JSDOM(html);
  const document = dom.window.document;
  
  // Helper to get text content while preserving $ signs
  const getTextContent = (element: Element): string => {
    return element.textContent?.replace(/\$(\d+)/g, '\\$$$1') || '';
  };

  // Process the HTML in a more structured way
  function processNode(node: Node): string {
    if (node.nodeType === node.TEXT_NODE) {
      return node.textContent?.replace(/\$(\d+)/g, '\\$$$1') || '';
    }

    if (node.nodeType !== node.ELEMENT_NODE) {
      return '';
    }

    const element = node as Element;
    let result = '';

    switch (element.tagName.toLowerCase()) {
      case 'h1':
        return `# ${getTextContent(element)}\n\n`;
      case 'h2':
        return `## ${getTextContent(element)}\n\n`;
      case 'h3':
        return `### ${getTextContent(element)}\n\n`;
      case 'strong':
      case 'b':
        return `**${getTextContent(element)}**`;
      case 'em':
      case 'i':
        return `*${getTextContent(element)}*`;
      case 'ul':
        return Array.from(element.children)
          .map(li => `- ${processNode(li)}`)
          .join('\n') + '\n\n';
      case 'ol':
        return Array.from(element.children)
          .map((li, index) => `${index + 1}. ${processNode(li)}`)
          .join('\n') + '\n\n';
      case 'li':
        return Array.from(element.childNodes)
          .map(child => processNode(child))
          .join('').trim();
      case 'p':
        return Array.from(element.childNodes)
          .map(child => processNode(child))
          .join('') + '\n\n';
      case 'br':
        return '\n';
      case 'a':
        const href = element.getAttribute('href');
        const text = getTextContent(element);
        return href ? `[${text}](${href})` : text;
      default:
        return Array.from(element.childNodes)
          .map(child => processNode(child))
          .join('');
    }
  }

  // Process the body content
  const result = Array.from(document.body.childNodes)
    .map(node => processNode(node))
    .join('')
    .trim();

  // Clean up any extra newlines
  return result.replace(/\n\n\n+/g, '\n\n');
}

// Helper function to extract links from HTML
function extractLinks(html: string | null): { text: string; href: string }[] {
  if (!html) return [];
  const dom = new JSDOM(html);
  const links = dom.window.document.querySelectorAll('a');
  return Array.from(links).map(link => ({
    text: link.textContent || '',
    href: link.getAttribute('href') || ''
  }));
}

// Helper function for date formatting and validation
function formatDate(dateStr: string | null, format: 'full' | 'date-only' = 'full'): string {
  if (!dateStr) return 'No date set';
  try {
    const date = new Date(dateStr);
    if (isNaN(date.getTime())) return 'Invalid date';
    
    if (format === 'date-only') {
      return date.toLocaleDateString(undefined, {
        year: 'numeric',
        month: '2-digit',
        day: '2-digit'
      });
    }
    
    return date.toLocaleString(undefined, {
      year: 'numeric',
      month: '2-digit',
      day: '2-digit',
      hour: '2-digit',
      minute: '2-digit',
      timeZoneName: 'short'
    });
  } catch (error) {
    return 'Invalid date';
  }
}

// Helper function to parse and validate date strings
function parseDate(dateStr: string | null): Date | null {
  if (!dateStr) return null;
  try {
    // If the date string is just YYYY-MM-DD, treat it as local timezone
    if (dateStr.match(/^\d{4}-\d{2}-\d{2}$/)) {
      const [year, month, day] = dateStr.split('-').map(Number);
      const date = new Date(year, month - 1, day);
      return isNaN(date.getTime()) ? null : date;
    }
    // Otherwise parse as ISO string
    const date = new Date(dateStr);
    return isNaN(date.getTime()) ? null : date;
  } catch {
    return null;
  }
}

// Helper function to check if a date is within a range
function isDateInRange(date: string | null, before?: string, after?: string): boolean {
  if (!date) return true; // Include assignments with no due date
  
  const dueDate = parseDate(date);
  if (!dueDate) return true; // Include if date parsing fails
  
  if (before) {
    const beforeDate = parseDate(before);
    if (beforeDate) {
      // Set to end of day (23:59:59.999) in local timezone
      beforeDate.setHours(23, 59, 59, 999);
      if (dueDate.getTime() > beforeDate.getTime()) return false;
    }
  }
  
  if (after) {
    const afterDate = parseDate(after);
    if (afterDate) {
      // Set to start of day (00:00:00.000) in local timezone
      afterDate.setHours(0, 0, 0, 0);
      if (dueDate.getTime() < afterDate.getTime()) return false;
    }
  }
  
  return true;
}

// Validate environment setup and print info
(async function validateSetup() {
  if (!canvasApiToken) {
    console.error("Warning: CANVAS_API_TOKEN not set. Server will not function correctly.");
  }
  
  if (!canvasDomain) {
    console.error("Warning: CANVAS_DOMAIN not set. Server will not function correctly.");
  }
  
  if (canvasApiToken && canvasDomain) {
    console.error(`Environment configured correctly for domain: ${canvasDomain}`);
    try {
      const user = await canvasApiRequest<CanvasUser>('/users/self');
      console.error(`Successfully authenticated as ${user.name} (${user.email})`);
    } catch (error) {
      console.error(`Authentication failed: ${(error as Error).message}`);
    }
  }
})();

// List courses tool
server.tool(
  "list_courses",
  "Lists all courses you are enrolled in, with options to filter by active, completed, or all courses.",
  {
    state: z.enum(['active', 'completed', 'all']).default('active')
      .describe("Filter courses by state: active, completed, or all"),
  },
  async ({ state }) => {
    try {
      const courses = await canvasApiRequest<CanvasCourse[]>(`/courses?enrollment_state=${state}&include[]=term`);
      
      if (courses.length === 0) {
        return {
          content: [{ 
            type: "text", 
            text: `No ${state} courses found.` 
          }]
        };
      }

      const courseList = courses.map((course) => {
        const termName = course.term ? `(${course.term.name})` : '';
        return `- ID: ${course.id} | ${course.name} ${termName}`;
      }).join('\n');

      return {
        content: [{ 
          type: "text", 
          text: `Your ${state} courses:\n\n${courseList}` 
        }]
      };
    } catch (error) {
      return {
        content: [{ 
          type: "text", 
          text: `Failed to fetch courses: ${(error as Error).message}` 
        }],
        isError: true
      };
    }
  }
);

// List active courses tool (using dashboard API for better performance)
server.tool(
  "canvas_list_active_courses", 
  "Lists only your active/current courses using the dashboard API. Much faster than list_courses.",
  {},
  async () => {
    try {
      const dashboardCards = await canvasApiRequest<any[]>(`/dashboard/dashboard_cards`);
      
      if (dashboardCards.length === 0) {
        return {
          content: [{ 
            type: "text", 
            text: "No active courses found in your dashboard." 
          }]
        };
      }

      const courseList = dashboardCards.map((card) => {
        const termName = card.term ? `(${card.term})` : '';
        return `- ID: ${card.id} | ${card.shortName} ${termName}`;
      }).join('\n');

      return {
        content: [{ 
          type: "text", 
          text: `Your active courses:\n\n${courseList}` 
        }]
      };
    } catch (error) {
      return {
        content: [{ 
          type: "text", 
          text: `Failed to fetch active courses: ${(error as Error).message}` 
        }],
        isError: true
      };
    }
  }
);

// Extend course and assignment types for search results
interface CourseWithAssignments extends CanvasCourse {
  assignments: CanvasAssignment[];
}

interface AssignmentWithCourse extends CanvasAssignment {
  courseName: string;
  courseId: number;
}

// Search assignments tool (across courses)
server.tool(
  "search_assignments",
  "Searches for assignments across all courses based on title, description, due dates, and course filters.",
  {
    query: z.string().optional().describe("Search term to find in assignment titles or descriptions. Use '*' as wildcard to match all. Optional if other filters like dates are specified."),
    dueBefore: z.string().optional().describe("Only include assignments due before this date (YYYY-MM-DD)"),
    dueAfter: z.string().optional().describe("Only include assignments due after this date (YYYY-MM-DD)"),
    includeCompleted: z.boolean().default(false).describe("Include assignments from completed courses"),
    courseId: z.string().or(z.number()).optional().describe("Optional: Limit search to specific course ID"),
  },
  async ({ query, dueBefore, dueAfter, includeCompleted, courseId }) => {
    try {
      // Normalize query: treat undefined, empty string, or "*" as wildcard
      const normalizedQuery = query?.trim() || "";
      const isWildcard = normalizedQuery === "" || normalizedQuery === "*";
      
      let courses: CanvasCourse[];
      
      // If courseId is provided, only search that course
      if (courseId) {
        courses = [await canvasApiRequest<CanvasCourse>(`/courses/${courseId}`)];
      } else {
        // Otherwise, get all courses based on state
        const courseState = includeCompleted ? 'all' : 'active';
        courses = await canvasApiRequest<CanvasCourse[]>(`/courses?enrollment_state=${courseState}`);
      }
      
      if (courses.length === 0) {
        return {
          content: [{ 
            type: "text", 
            text: "No courses found." 
          }]
        };
      }

      // Search assignments in each course
      let allResults: AssignmentWithCourse[] = [];
      
      for (const course of courses) {
        try {
          // Build the assignments query
          let assignmentsUrl = `/courses/${course.id}/assignments?per_page=100&order_by=due_at&include[]=submission`;
          
          // Add date filtering parameters if provided
          const params = new URLSearchParams();
          
          // Canvas API uses bucket parameter for broad date filtering
          if (dueAfter && !dueBefore) {
            params.append('bucket', 'future');
          } else if (dueBefore && !dueAfter) {
            params.append('bucket', 'past');
          }
          
          // Add specific date range parameters
          if (dueAfter) {
            const afterDate = parseDate(dueAfter);
            if (afterDate) {
              afterDate.setHours(0, 0, 0, 0);
              params.append('due_after', afterDate.toISOString());
            }
          }
          if (dueBefore) {
            const beforeDate = parseDate(dueBefore);
            if (beforeDate) {
              beforeDate.setHours(23, 59, 59, 999);
              params.append('due_before', beforeDate.toISOString());
            }
          }
          
          if (params.toString()) {
            assignmentsUrl += `&${params.toString()}`;
          }

          console.error(`Fetching assignments from URL: ${assignmentsUrl}`); // Debug logging
          const assignments = await canvasApiRequest<CanvasAssignment[]>(assignmentsUrl);
          console.error(`Found ${assignments.length} assignments in course ${course.id}`); // Debug logging
          
          // Filter by search terms if query is provided (and not a wildcard)
          const matchingAssignments = isWildcard ? 
            assignments : 
            assignments.filter((assignment) => {
              // Search in title and description
              const searchTerms = normalizedQuery.toLowerCase().split(/\s+/).filter(term => term.length > 0);
              const titleMatch = searchTerms.some(term => 
                assignment.name.toLowerCase().includes(term)
              );
              
              const descriptionMatch = assignment.description ? 
                searchTerms.some(term => 
                  htmlToPlainText(assignment.description).toLowerCase().includes(term)
                ) : false;
              
              return titleMatch || descriptionMatch;
            });
          
          // Double-check date range (in case API filter wasn't exact)
          const dateFilteredAssignments = matchingAssignments.filter(assignment => {
            // Skip local date filtering if the API is already handling it
            if ((dueAfter && !dueBefore && params.has('bucket')) || 
                (dueBefore && !dueAfter && params.has('bucket'))) {
              return true;
            }
            return isDateInRange(assignment.due_at, dueBefore, dueAfter);
          });
          
          // Add course information to each matching assignment
          dateFilteredAssignments.forEach((assignment) => {
            allResults.push({
              ...assignment,
              courseName: course.name,
              courseId: course.id
            });
          });
        } catch (error) {
          console.error(`Error searching in course ${course.id}: ${(error as Error).message}`);
          // Continue with other courses even if one fails
        }
      }
      
      // Sort results by due date
      allResults.sort((a, b) => {
        // Put assignments with no due date at the end
        if (!a.due_at && !b.due_at) return 0;
        if (!a.due_at) return 1;
        if (!b.due_at) return -1;
        
        const dateA = parseDate(a.due_at);
        const dateB = parseDate(b.due_at);
        if (!dateA || !dateB) return 0;
        return dateA.getTime() - dateB.getTime();
      });
      
      if (allResults.length === 0) {
        const dateRange = [];
        if (dueAfter) dateRange.push(`after ${dueAfter}`);
        if (dueBefore) dateRange.push(`before ${dueBefore}`);
        const dateStr = dateRange.length > 0 ? ` due ${dateRange.join(' and ')}` : '';
        // Don't show "*" or empty query in the query string - it's just a wildcard indicator
        const queryStr = !isWildcard ? ` matching "${normalizedQuery}"` : '';
        
        return {
          content: [{ 
            type: "text", 
            text: `No assignments found${queryStr}${dateStr}.` 
          }]
        };
      }

      const resultsList = allResults.map((assignment) => {
        const dueDate = formatDate(assignment.due_at);
        const status = assignment.published ? '' : ' (Unpublished)';
        return [
          `- Course: ${assignment.courseName} (ID: ${assignment.courseId})`,
          `  Assignment: ${assignment.name}${status} (ID: ${assignment.id})`,
          `  Due: ${dueDate}`
        ].join('\n');
      }).join('\n\n');

      const dateRange = [];
      if (dueAfter) dateRange.push(`after ${dueAfter}`);
      if (dueBefore) dateRange.push(`before ${dueBefore}`);
      const dateStr = dateRange.length > 0 ? ` due ${dateRange.join(' and ')}` : '';
      // Don't show "*" or empty query in the query string - it's just a wildcard indicator
      const queryStr = !isWildcard ? ` matching "${normalizedQuery}"` : '';

      return {
        content: [{ 
          type: "text", 
          text: `Found ${allResults.length} assignments${queryStr}${dateStr}:\n\n${resultsList}` 
        }]
      };
    } catch (error) {
      return {
        content: [{ 
          type: "text", 
          text: `Search failed: ${(error as Error).message}` 
        }],
        isError: true
      };
    }
  }
);

// Get assignment details tool
server.tool(
  "get_assignment",
  "Retrieves detailed information about a specific assignment, including its description, submission requirements, and embedded links.",
  {
    courseId: z.string().or(z.number()).describe("Course ID"),
    assignmentId: z.string().or(z.number()).describe("Assignment ID"),
    formatType: z.enum(['full', 'plain', 'markdown']).default('markdown')
      .describe("Format type: full (HTML), plain (text only), or markdown (formatted)"),
  },
  async ({ courseId, assignmentId, formatType }) => {
    try {
      const assignment = await canvasApiRequest<CanvasAssignment>(`/courses/${courseId}/assignments/${assignmentId}`);
      
      let description: string;
      let links: { text: string; href: string }[] = [];
      
      if (assignment.description) {
        links = extractLinks(assignment.description);
      }

      switch (formatType) {
        case 'full':
          description = assignment.description || 'No description available';
          break;
        case 'plain':
          description = htmlToPlainText(assignment.description) || 'No description available';
          break;
        case 'markdown':
        default:
          description = assignment.description ? 
            convertHtmlToMarkdown(assignment.description) : 
            'No description available';
          break;
      }
      
      const details = [
        `# ${assignment.name}`,
        ``,
        `**Course ID:** ${courseId}`,
        `**Assignment ID:** ${assignment.id}`,
        `**Due Date:** ${formatDate(assignment.due_at)}`,
        `**Points Possible:** ${assignment.points_possible}`,
        `**Status:** ${assignment.published ? 'Published' : 'Unpublished'}${assignment.only_visible_to_overrides ? ' (Only visible to specific students)' : ''}`,
        ``,
        `## Submission Requirements`,
        `- **Submission Type:** ${assignment.submission_types?.join(', ') || 'Not specified'}`,
      ];

      // Add allowed file extensions if relevant
      if (assignment.submission_types?.includes('online_upload') && assignment.allowed_extensions?.length) {
        details.push(`- **Allowed File Types:** ${assignment.allowed_extensions.map(ext => `\`.${ext}\``).join(', ')}`);
      }

      // Add attempt limits if specified
      if (assignment.allowed_attempts !== null && assignment.allowed_attempts !== -1) {
        details.push(`- **Allowed Attempts:** ${assignment.allowed_attempts}`);
      }

      // Add grading type info
      details.push(`- **Grading Type:** ${assignment.grading_type.replace(/_/g, ' ').toLowerCase()}`);

      // Add time restrictions if any
      if (assignment.unlock_at || assignment.lock_at) {
        details.push(`- **Time Restrictions:**`);
        if (assignment.unlock_at) {
          details.push(`  - Available from: ${formatDate(assignment.unlock_at)}`);
        }
        if (assignment.lock_at) {
          details.push(`  - Locks at: ${formatDate(assignment.lock_at)}`);
        }
      }

      // Add group assignment info if relevant
      if (assignment.has_group_assignment) {
        details.push(`- **Group Assignment:** Yes`);
      }

      // Add peer review info if enabled
      if (assignment.peer_reviews) {
        details.push(`- **Peer Reviews Required:** Yes`);
      }

      // Add word count requirement if specified
      if (assignment.word_count) {
        details.push(`- **Required Word Count:** ${assignment.word_count}`);
      }

      // Add external tool info if present
      if (assignment.external_tool_tag_attributes?.url) {
        details.push(`- **External Tool Required:** Yes`);
        details.push(`  - Tool URL: ${assignment.external_tool_tag_attributes.url}`);
        if (assignment.external_tool_tag_attributes.new_tab) {
          details.push(`  - Opens in new tab: Yes`);
        }
      }

      // Add plagiarism detection info
      if (assignment.turnitin_enabled || assignment.vericite_enabled) {
        details.push(`- **Plagiarism Detection:**`);
        if (assignment.turnitin_enabled) details.push(`  - Turnitin enabled`);
        if (assignment.vericite_enabled) details.push(`  - VeriCite enabled`);
      }

      // Add rubric information if available
      if (assignment.rubric && assignment.rubric.length > 0) {
        details.push('', '## Rubric');
        if (assignment.use_rubric_for_grading) {
          details.push('*This rubric is used for grading*', '');
        }
        assignment.rubric.forEach(criterion => {
          details.push(`### ${criterion.description} (${criterion.points} points)`);
          if (criterion.long_description) {
            details.push(criterion.long_description);
          }
          details.push('');
        });
      }

      // Add special requirements
      const specialReqs = [];
      if (assignment.anonymize_students) specialReqs.push('Anonymous Grading Enabled');
      if (assignment.require_lockdown_browser) specialReqs.push('Lockdown Browser Required');
      if (assignment.annotatable_attachment_id) specialReqs.push('Annotation Required');
      if (specialReqs.length > 0) {
        details.push('', '## Special Requirements', '');
        specialReqs.forEach(req => details.push(`- ${req}`));
      }

      // Add lock status if relevant
      if (assignment.locked_for_user) {
        details.push('', '## Access Restrictions', '');
        details.push(assignment.lock_explanation || 'This assignment is currently locked.');
      }

      details.push(
        ``,
        `## Description`,
        ``,
        description
      );

      // Add links section if any links were found
      if (links.length > 0) {
        details.push('', '## Required Materials and Links', '');
        links.forEach(link => {
          details.push(`- [${link.text}](${link.href})`);
        });
      }

      return {
        content: [{ 
          type: "text", 
          text: details.join('\n')
        }]
      };
    } catch (error) {
      return {
        content: [{ 
          type: "text", 
          text: `Failed to fetch assignment details: ${(error as Error).message}` 
        }],
        isError: true
      };
    }
  }
);

// ---------------------------------------------------------------------------
// Course materials: modules, pages and files
// ---------------------------------------------------------------------------

// Where download_file saves files. One subfolder per course.
const downloadDir = path.resolve(process.env.CANVAS_DOWNLOAD_DIR || path.join(homedir(), "Downloads", "Canvas"));

interface CanvasModuleItem {
  id: number;
  title: string;
  type: string; // Page, File, SubHeader, ExternalUrl, ExternalTool, Assignment, Quiz, Discussion
  indent?: number;
  page_url?: string;
  content_id?: number;
  external_url?: string;
  html_url?: string;
}

interface CanvasModule {
  id: number;
  name: string;
  items_count: number;
  items?: CanvasModuleItem[];
  state?: string;
}

interface CanvasPage {
  url: string;
  title: string;
  body?: string | null;
  updated_at?: string;
  locked_for_user?: boolean;
  lock_explanation?: string;
}

interface CanvasFile {
  id: number;
  display_name: string;
  filename: string;
  "content-type": string;
  size: number;
  url: string;
  updated_at: string;
  locked_for_user?: boolean;
  lock_explanation?: string;
}

class CanvasApiError extends Error {
  constructor(public status: number, message: string) {
    super(message);
  }
}

// IDs go straight into API paths, so only accept plain numbers.
const idParam = z.string().regex(/^\d+$/, "Must be a numeric Canvas ID").or(z.number().int().positive());

// Only ever send the token to the configured Canvas host.
function authHeadersFor(url: string): Record<string, string> {
  return new URL(url).host === canvasDomain ? { Authorization: `Bearer ${canvasApiToken}` } : {};
}

function nextPageUrl(linkHeader: string | null): string | null {
  if (!linkHeader) return null;
  for (const part of linkHeader.split(",")) {
    const match = part.match(/<([^>]+)>;\s*rel="next"/);
    if (match) {
      const next = new URL(match[1]);
      return next.host === canvasDomain ? next.toString() : null;
    }
  }
  return null;
}

// GET a list endpoint and follow Canvas pagination (Link: rel="next").
async function canvasApiRequestAll<T>(apiPath: string, maxPages = 20): Promise<T[]> {
  if (!canvasApiToken) {
    throw new Error("Canvas API token not set. Please check CANVAS_API_TOKEN environment variable.");
  }
  const results: T[] = [];
  let url: string | null = `${getBaseUrl()}${apiPath}`;
  for (let page = 0; url && page < maxPages; page++) {
    const response = await fetch(url, { headers: authHeadersFor(url) });
    if (!response.ok) {
      const error = await response.text();
      throw new CanvasApiError(response.status, `Canvas API error: ${response.status} - ${error}`);
    }
    results.push(...((await response.json()) as T[]));
    url = nextPageUrl(response.headers.get("link"));
  }
  return results;
}

async function mapLimit<T, R>(items: T[], limit: number, fn: (item: T) => Promise<R>): Promise<R[]> {
  const out: R[] = new Array(items.length);
  let next = 0;
  const workers = Array.from({ length: Math.min(limit, items.length) }, async () => {
    while (next < items.length) {
      const index = next++;
      out[index] = await fn(items[index]);
    }
  });
  await Promise.all(workers);
  return out;
}

function formatSize(bytes: number): string {
  if (bytes < 1024) return `${bytes} B`;
  if (bytes < 1024 * 1024) return `${(bytes / 1024).toFixed(0)} KB`;
  return `${(bytes / (1024 * 1024)).toFixed(1)} MB`;
}

// Modules with many items may come back without them; fetch those separately.
async function getModulesWithItems(courseId: string | number): Promise<CanvasModule[]> {
  const modules = await canvasApiRequestAll<CanvasModule>(`/courses/${courseId}/modules?include[]=items&per_page=100`);
  for (const module of modules) {
    if (!module.items || module.items.length < module.items_count) {
      module.items = await canvasApiRequestAll<CanvasModuleItem>(`/courses/${courseId}/modules/${module.id}/items?per_page=100`);
    }
  }
  return modules;
}

function formatModuleItem(item: CanvasModuleItem): string {
  const pad = "  ".repeat(item.indent ?? 0);
  switch (item.type) {
    case "SubHeader":
      return `${pad}- [text] ${item.title}`;
    case "Page":
      return `${pad}- [page] ${item.title} → page_url: ${item.page_url}`;
    case "File":
      return `${pad}- [file] ${item.title} → file id: ${item.content_id}`;
    case "Assignment":
      return `${pad}- [assignment] ${item.title} → assignment id: ${item.content_id}`;
    case "Quiz":
      return `${pad}- [quiz] ${item.title} → quiz id: ${item.content_id}`;
    case "Discussion":
      return `${pad}- [discussion] ${item.title} → discussion id: ${item.content_id}`;
    case "ExternalUrl":
      return `${pad}- [link] ${item.title} → ${item.external_url}`;
    case "ExternalTool":
      return `${pad}- [external tool] ${item.title} → ${item.html_url ?? ""}`;
    default:
      return `${pad}- [${item.type.toLowerCase()}] ${item.title}`;
  }
}

async function getPage(courseId: string | number, pageUrl: string): Promise<CanvasPage> {
  const endpoint = pageUrl === "front_page"
    ? `/courses/${courseId}/front_page`
    : `/courses/${courseId}/pages/${encodeURIComponent(pageUrl)}`;
  return canvasApiRequest<CanvasPage>(endpoint);
}

// Files linked from a page body, e.g. https://canvas.example.edu/courses/1/files/123?wrap=1
function extractFileLinks(html: string | null | undefined): { id: number; name: string }[] {
  if (!html) return [];
  const dom = new JSDOM(html);
  const found = new Map<number, string>();
  for (const link of Array.from(dom.window.document.querySelectorAll("a[href]"))) {
    const href = link.getAttribute("href") || "";
    let parsed: URL;
    try {
      parsed = new URL(href, `https://${canvasDomain}`);
    } catch {
      continue;
    }
    if (parsed.host !== canvasDomain) continue;
    const match = parsed.pathname.match(/\/files\/(\d+)/);
    if (!match) continue;
    const id = Number(match[1]);
    if (!found.has(id)) {
      found.set(id, link.getAttribute("title") || link.textContent?.trim() || `file ${id}`);
    }
  }
  return Array.from(found, ([id, name]) => ({ id, name }));
}

function safeFileName(name: string, fallback: string): string {
  const cleaned = name
    .replace(/[\/\\:\x00-\x1f\x7f]/g, "_")
    .replace(/^\.+/, "")
    .trim()
    .slice(0, 200);
  return cleaned || fallback;
}

// Download a URL to disk. The token is only sent to the Canvas host, never to the
// storage host Canvas redirects to.
async function downloadTo(url: string, target: string): Promise<void> {
  let current = url;
  for (let hop = 0; hop < 6; hop++) {
    const response = await fetch(current, { headers: authHeadersFor(current), redirect: "manual" });
    if (response.status >= 300 && response.status < 400) {
      const location = response.headers.get("location");
      if (!location) throw new Error(`Redirect without a location (HTTP ${response.status})`);
      current = new URL(location, current).toString();
      continue;
    }
    if (!response.ok || !response.body) {
      throw new Error(`Download failed: HTTP ${response.status}`);
    }
    const partial = `${target}.part`;
    try {
      await pipeline(response.body, createWriteStream(partial));
      renameSync(partial, target);
    } catch (error) {
      if (existsSync(partial)) unlinkSync(partial);
      throw error;
    }
    return;
  }
  throw new Error("Too many redirects");
}

// List modules tool
server.tool(
  "list_modules",
  "Lists a course's modules (usually one per week) with every item in order: pages, files, assignments, links and plain-text headers. Materials are often named here. Use page_url with get_page and file id with download_file.",
  {
    courseId: idParam.describe("Course ID"),
  },
  async ({ courseId }) => {
    try {
      const modules = await getModulesWithItems(courseId);
      if (modules.length === 0) {
        return {
          content: [{
            type: "text",
            text: "This course has no modules visible to you. Try list_pages or list_files instead.",
          }],
        };
      }

      const sections = modules.map((module) => {
        const locked = module.state === "locked" ? " (locked)" : "";
        const items = (module.items ?? []).map(formatModuleItem);
        return [`## ${module.name}${locked}`, ...(items.length ? items : ["- (no items)"])].join("\n");
      });

      return {
        content: [{
          type: "text",
          text: `Modules in course ${courseId}:\n\n${sections.join("\n\n")}`,
        }],
      };
    } catch (error) {
      return {
        content: [{ type: "text", text: `Failed to fetch modules: ${(error as Error).message}` }],
        isError: true,
      };
    }
  }
);

// List pages tool
server.tool(
  "list_pages",
  "Lists the wiki pages in a course. Some courses turn this list off; their pages are still reachable through list_modules.",
  {
    courseId: idParam.describe("Course ID"),
  },
  async ({ courseId }) => {
    try {
      const pages = await canvasApiRequestAll<CanvasPage>(`/courses/${courseId}/pages?per_page=100&sort=title`);
      if (pages.length === 0) {
        return { content: [{ type: "text", text: "No pages found in this course." }] };
      }
      const list = pages.map((page) => `- ${page.title} → page_url: ${page.url}`).join("\n");
      return {
        content: [{ type: "text", text: `Pages in course ${courseId}:\n\n${list}` }],
      };
    } catch (error) {
      if (error instanceof CanvasApiError && (error.status === 403 || error.status === 404)) {
        return {
          content: [{
            type: "text",
            text: "The Pages list is turned off for students in this course. Use list_modules to find its pages.",
          }],
        };
      }
      return {
        content: [{ type: "text", text: `Failed to fetch pages: ${(error as Error).message}` }],
        isError: true,
      };
    }
  }
);

// Get page tool
server.tool(
  "get_page",
  "Reads a course page as text, and lists the files linked on it (lecture slides, readings, cases) with their file ids for download_file.",
  {
    courseId: idParam.describe("Course ID"),
    pageUrl: z.string().min(1).describe("The page_url from list_modules or list_pages, or 'front_page' for the course home page"),
  },
  async ({ courseId, pageUrl }) => {
    try {
      let page: CanvasPage;
      try {
        page = await getPage(courseId, pageUrl);
      } catch (error) {
        if (pageUrl === "front_page" && (error as Error).message.includes("404")) {
          return { content: [{ type: "text", text: "This course has no home page set. Use list_modules or list_pages instead." }] };
        }
        throw error;
      }
      const parts = [`# ${page.title}`, ""];

      if (page.locked_for_user) {
        parts.push(page.lock_explanation || "This page is currently locked.");
        return { content: [{ type: "text", text: parts.join("\n") }] };
      }

      parts.push(page.body ? convertHtmlToMarkdown(page.body) : "(This page is empty.)");

      const files = extractFileLinks(page.body);
      if (files.length > 0) {
        parts.push("", "## Files linked on this page", "");
        files.forEach((file) => parts.push(`- ${file.name} → file id: ${file.id}`));
      }

      return { content: [{ type: "text", text: parts.join("\n") }] };
    } catch (error) {
      return {
        content: [{ type: "text", text: `Failed to fetch page: ${(error as Error).message}` }],
        isError: true,
      };
    }
  }
);

// List files tool
server.tool(
  "list_files",
  "Lists the files in a course (slides, readings, cases): the Files tab plus every file in modules or linked on pages. Works when the course hides its Files tab.",
  {
    courseId: idParam.describe("Course ID"),
  },
  async ({ courseId }) => {
    try {
      // 1. The Files tab, when students can see it.
      let tabFiles: CanvasFile[] | null = null;
      try {
        tabFiles = await canvasApiRequestAll<CanvasFile>(`/courses/${courseId}/files?per_page=100&sort=name`);
      } catch (error) {
        if (!(error instanceof CanvasApiError && (error.status === 403 || error.status === 404))) throw error;
      }

      // 2. Files in modules and linked on pages. Slides are often only here.
      const found = new Map<number, { name: string; where: string }>();
      const pagesToScan = new Map<string, string>(); // page_url -> where

      const modules = await getModulesWithItems(courseId).catch(() => [] as CanvasModule[]);
      for (const module of modules) {
        for (const item of module.items ?? []) {
          if (item.type === "File" && item.content_id && !found.has(item.content_id)) {
            found.set(item.content_id, { name: item.title, where: module.name });
          }
          if (item.type === "Page" && item.page_url && !pagesToScan.has(item.page_url)) {
            pagesToScan.set(item.page_url, `${module.name} › ${item.title}`);
          }
        }
      }

      const pages = await canvasApiRequestAll<CanvasPage>(`/courses/${courseId}/pages?per_page=100`).catch(() => [] as CanvasPage[]);
      for (const page of pages) {
        if (!pagesToScan.has(page.url)) pagesToScan.set(page.url, page.title);
      }

      await mapLimit(Array.from(pagesToScan), 5, async ([pageUrl, where]) => {
        try {
          const page = await getPage(courseId, pageUrl);
          for (const file of extractFileLinks(page.body)) {
            if (!found.has(file.id)) found.set(file.id, { name: file.name, where });
          }
        } catch {
          // Locked or deleted page: skip it.
        }
      });

      const sections: string[] = [];
      if (tabFiles === null) {
        sections.push("This course hides its Files tab from students, so this list comes from its modules and pages.");
      } else if (tabFiles.length > 0) {
        const where = new Map(Array.from(found, ([id, file]) => [id, file.where]));
        const list = tabFiles.map((file) => {
          const location = where.has(file.id) ? ` (in: ${where.get(file.id)})` : "";
          return `- ${file.display_name} (${formatSize(file.size)}, updated ${formatDate(file.updated_at, "date-only")})${location} → file id: ${file.id}`;
        });
        sections.push(`## Files tab (${tabFiles.length})\n\n${list.join("\n")}`);
      }

      const tabIds = new Set((tabFiles ?? []).map((file) => file.id));
      const extra = Array.from(found).filter(([id]) => !tabIds.has(id));
      if (extra.length > 0) {
        const heading = tabFiles === null
          ? `## Files in modules and pages (${extra.length})`
          : `## Also linked in modules and pages, not in the Files tab (${extra.length})`;
        const list = extra.map(([id, file]) => `- ${file.name} (in: ${file.where}) → file id: ${id}`);
        sections.push(`${heading}\n\n${list.join("\n")}`);
      }

      if (tabIds.size === 0 && extra.length === 0) {
        return { content: [{ type: "text", text: "No files found in this course's Files tab, modules or pages." }] };
      }

      return {
        content: [{ type: "text", text: `Files in course ${courseId}:\n\n${sections.join("\n\n")}` }],
      };
    } catch (error) {
      return {
        content: [{ type: "text", text: `Failed to fetch files: ${(error as Error).message}` }],
        isError: true,
      };
    }
  }
);

// Save a Canvas file under downloadDir/<course name>/. Reuses an existing copy
// with the same name and size; otherwise picks "name (2).ext", "name (3).ext", ...
async function saveCanvasFile(
  fileId: string | number,
  courseId?: string | number
): Promise<{ file: CanvasFile; target: string; alreadyDownloaded: boolean }> {
  const file = await canvasApiRequest<CanvasFile>(`/files/${fileId}`);
  if (file.locked_for_user || !file.url) {
    throw new Error(`"${file.display_name}" is locked: ${file.lock_explanation || "no download available."}`);
  }

  let folderName = "Other";
  if (courseId) {
    const course = await canvasApiRequest<CanvasCourse>(`/courses/${courseId}`).catch(() => null);
    folderName = safeFileName(course?.name ?? `course-${courseId}`, `course-${courseId}`);
  }
  const folder = path.join(downloadDir, folderName);
  if (!path.resolve(folder).startsWith(downloadDir + path.sep)) {
    throw new Error("Refusing to write outside the download folder");
  }
  mkdirSync(folder, { recursive: true });

  const baseName = safeFileName(file.display_name || file.filename, `file-${file.id}`);
  const ext = path.extname(baseName);
  const stem = baseName.slice(0, baseName.length - ext.length);
  for (let n = 1; ; n++) {
    const target = path.join(folder, n === 1 ? baseName : `${stem} (${n})${ext}`);
    if (!existsSync(target)) {
      await downloadTo(file.url, target);
      return { file, target, alreadyDownloaded: false };
    }
    if (statSync(target).size === file.size) {
      return { file, target, alreadyDownloaded: true };
    }
  }
}

// Download file tool
server.tool(
  "download_file",
  `Downloads a course file to the user's computer (${downloadDir}/<course name>/) and returns where it was saved. To read a file's contents, use read_file instead.`,
  {
    fileId: idParam.describe("File ID from list_modules, get_page or list_files"),
    courseId: idParam.optional().describe("Course ID, used to name the folder the file is saved in"),
  },
  async ({ fileId, courseId }) => {
    try {
      const { file, target, alreadyDownloaded } = await saveCanvasFile(fileId, courseId);
      return {
        content: [{
          type: "text",
          text: alreadyDownloaded
            ? `Already downloaded: "${file.display_name}" is at ${target}`
            : `Saved "${file.display_name}" (${formatSize(file.size)}) to ${target}`,
        }],
      };
    } catch (error) {
      return {
        content: [{ type: "text", text: `Failed to download file: ${(error as Error).message}` }],
        isError: true,
      };
    }
  }
);

// Read file tool
const READ_LIMIT_CHARS = 100_000;
const TEXT_EXTENSIONS = new Set([".txt", ".md", ".csv", ".tsv", ".json", ".ipynb", ".py", ".r", ".sql", ".html", ".xml"]);

// "5" -> [5, 5], "5-12" -> [5, 12], "5-" -> [5, total]
function parsePageRange(pages: string | undefined, total: number): [number, number] {
  if (!pages) return [1, total];
  const match = pages.trim().match(/^(\d+)(?:\s*-\s*(\d*))?$/);
  if (!match) throw new Error(`Invalid page range "${pages}". Use e.g. "5" or "5-12".`);
  const first = Math.max(1, Number(match[1]));
  const last = match[2] === undefined ? first : match[2] === "" ? total : Number(match[2]);
  if (first > total) throw new Error(`The file has only ${total} pages.`);
  return [first, Math.min(Math.max(first, last), total)];
}

async function readPdfText(filePath: string, pages: string | undefined): Promise<string> {
  // Loaded on first use so the server starts quickly.
  const { getDocument } = await import("pdfjs-dist/legacy/build/pdf.mjs");
  const data = new Uint8Array(readFileSync(filePath));
  // enableXfa stays off (default) so PDF forms aren't rendered as HTML; scripts in PDFs never run here.
  const loadingTask = getDocument({ data, disableFontFace: true, verbosity: 0 });
  const pdf = await loadingTask.promise;
  try {
    const [first, last] = parsePageRange(pages, pdf.numPages);
    const out: string[] = [];
    let length = 0;
    let emptyPages = 0;
    for (let n = first; n <= last; n++) {
      const page = await pdf.getPage(n);
      const content = await page.getTextContent();
      const text = content.items
        .map((item) => ("str" in item ? item.str + (item.hasEOL ? "\n" : "") : ""))
        .join("")
        .replace(/[ \t]+\n/g, "\n")
        .replace(/\n{3,}/g, "\n\n")
        .trim();
      if (!text) emptyPages++;
      const block = `--- page ${n} ---\n${text || "(no text on this page)"}`;
      if (length + block.length > READ_LIMIT_CHARS && out.length > 0) {
        out.push(`[Stopped at page ${n - 1} of ${pdf.numPages} to keep the reply short. Call read_file with pages "${n}-${last}" for the rest.]`);
        break;
      }
      out.push(block);
      length += block.length;
    }
    const header = `PDF, ${pdf.numPages} pages. Showing pages ${first}-${last}.`;
    const scanned = emptyPages === last - first + 1
      ? "\n\nNo text found: this PDF is probably scanned images, so its text can't be extracted."
      : "";
    return `${header}${scanned}\n\n${out.join("\n\n")}`;
  } finally {
    await loadingTask.destroy();
  }
}

server.tool(
  "read_file",
  "Reads a course file and returns its text: PDFs page by page (lecture slides, readings, cases), plus plain-text files like .txt, .csv, .ipynb. The file is also saved to the user's computer. Images and diagrams are not included.",
  {
    fileId: idParam.describe("File ID from list_modules, get_page or list_files"),
    courseId: idParam.optional().describe("Course ID, used to name the folder the file is saved in"),
    pages: z.string().optional().describe("PDF page range, e.g. \"5\" or \"5-12\" or \"5-\". Omit to read the whole file."),
  },
  async ({ fileId, courseId, pages }) => {
    try {
      // Check the type first so unreadable files (datasets, zips) aren't downloaded for nothing.
      const meta = await canvasApiRequest<CanvasFile>(`/files/${fileId}`);
      const ext = path.extname(meta.display_name || meta.filename || "").toLowerCase();
      const type = meta["content-type"] || "";
      const isPdf = type === "application/pdf" || ext === ".pdf";
      const isText = type.startsWith("text/") || TEXT_EXTENSIONS.has(ext);
      if (!isPdf && !isText) {
        return {
          content: [{
            type: "text",
            text: `"${meta.display_name}" is a ${type || ext || "file of unknown type"}, which can't be read as text. Only PDFs and plain-text files can. Use download_file to save it for the user.`,
          }],
        };
      }

      const { file, target } = await saveCanvasFile(fileId, courseId);
      const heading = `# ${file.display_name}\nSaved at ${target}\n\n`;

      if (isPdf) {
        return { content: [{ type: "text", text: heading + (await readPdfText(target, pages)) }] };
      }

      let text = readFileSync(target, "utf8");
      if (text.length > READ_LIMIT_CHARS) {
        text = `${text.slice(0, READ_LIMIT_CHARS)}\n\n[Cut off after ${READ_LIMIT_CHARS} characters of ${text.length}.]`;
      }
      return { content: [{ type: "text", text: heading + text }] };
    } catch (error) {
      return {
        content: [{ type: "text", text: `Failed to read file: ${(error as Error).message}` }],
        isError: true,
      };
    }
  }
);

// Assignment content resource
server.resource(
  "assignment_content",
  new ResourceTemplate("canvas://courses/{courseId}/assignments/{assignmentId}", { list: undefined }),
  async (uri, { courseId, assignmentId }) => {
    try {
      const assignment = await canvasApiRequest<CanvasAssignment>(`/courses/${courseId}/assignments/${assignmentId}`);
      
      // Format the content nicely
      const content = [
        `# ${assignment.name}`,
        ``,
        `**Due Date:** ${assignment.due_at ? new Date(assignment.due_at).toLocaleString() : 'No due date'}`,
        `**Points Possible:** ${assignment.points_possible}`,
        `**Submission Type:** ${assignment.submission_types?.join(', ') || 'Not specified'}`,
        ``,
        `## Description`,
        ``,
        assignment.description || 'No description available'
      ].join('\n');

      return {
        contents: [{
          uri: uri.href,
          text: content,
          mimeType: "text/markdown"
        }]
      };
    } catch (error) {
      throw new Error(`Failed to fetch assignment content: ${(error as Error).message}`);
    }
  }
);

// Start the server
(async () => {
  try {
    const transport = new StdioServerTransport();
    await server.connect(transport);
    console.error("Canvas MCP Server started on stdio");
  } catch (error) {
    console.error("Server failed to start:", error);
    process.exit(1);
  }
})();