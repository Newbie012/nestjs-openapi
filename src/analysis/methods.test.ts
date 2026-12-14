import { describe, it, expect, beforeEach } from 'vitest';
import { Option } from 'effect';
import {
  Project,
  MethodDeclaration,
  ScriptTarget,
  ClassDeclaration,
} from 'ts-morph';
import { getMethodInfo, type ExtractParametersOptions } from './methods.js';
import type { MethodInfo } from '../model/domain.js';

class TestSetup {
  private project: Project;

  constructor() {
    this.project = new Project({
      useInMemoryFileSystem: true,
      compilerOptions: {
        target: ScriptTarget.Latest,
        experimentalDecorators: true,
        emitDecoratorMetadata: true,
      },
    });
  }

  createControllerWithMethod(code: string): {
    controller: ClassDeclaration;
    method: MethodDeclaration;
  } {
    const sourceFile = this.project.createSourceFile(
      `test-${Date.now()}.ts`,
      code,
    );
    const controller = sourceFile.getClasses()[0];
    const method = controller.getMethods()[0];
    return { controller, method };
  }

  getMethodInfo(
    code: string,
    options?: ExtractParametersOptions,
  ): MethodInfo | undefined {
    const { controller, method } = this.createControllerWithMethod(code);
    const result = getMethodInfo(controller, method, options);
    return Option.isSome(result) ? result.value : undefined;
  }
}

describe('getMethodInfo', () => {
  let testSetup: TestSetup;

  beforeEach(() => {
    testSetup = new TestSetup();
  });

  describe('Path parameter transformation', () => {
    it('should preserve :param syntax in paths', () => {
      const code = `
        import { Controller, Get, Param } from '@nestjs/common';

        @Controller('/api/users')
        class UsersController {
          @Get(':id/profile/:section')
          getUserProfile(@Param('id') id: string, @Param('section') section: string) {
            return { id, section };
          }
        }
      `;

      const info = testSetup.getMethodInfo(code);

      expect(info?.path).toBe('/api/users/:id/profile/:section');
      expect(info?.httpMethod).toBe('GET');
    });

    it('should handle root paths correctly', () => {
      const code = `
        @Controller('/users')
        class UsersController {
          @Get()
          getUsers() {
            return [];
          }
        }
      `;

      const info = testSetup.getMethodInfo(code);

      expect(info?.path).toBe('/users');
    });
  });

  describe('Decorator extraction', () => {
    it('should include controller-level decorators for filtering', () => {
      const code = `
        function InternalPort(): ClassDecorator {
          return () => {};
        }

        @InternalPort()
        @Controller('/internal')
        class InternalController {
          @Get('secret')
          getSecret() {
            return {};
          }
        }
      `;

      const info = testSetup.getMethodInfo(code);

      expect(info?.decorators).toEqual(
        expect.arrayContaining(['InternalPort', 'Controller', 'Get']),
      );
    });
  });

  describe('@ApiExtension extraction', () => {
    it('adds method extensions with object, array, number and boolean values', () => {
      const code = `
        import { Controller, Get } from '@nestjs/common';
        import { ApiExtension } from '@nestjs/swagger';

        const LIMIT = 60;

        @Controller('/books')
        class BooksController {
          @Get()
          @ApiExtension('x-rate-limit', { perMinute: LIMIT, burst: true })
          @ApiExtension('x-audiences', ['public', 'partners'])
          @ApiExtension('x-cost', 3)
          @ApiExtension('x-internal', false)
          findAll() {
            return [];
          }
        }
      `;

      const info = testSetup.getMethodInfo(code);

      expect(info?.extensions).toEqual({
        'x-rate-limit': { perMinute: 60, burst: true },
        'x-audiences': ['public', 'partners'],
        'x-cost': 3,
        'x-internal': false,
      });
    });

    it('applies controller extensions to its methods, the method winning', () => {
      const code = `
        import { Controller, Get } from '@nestjs/common';
        import { ApiExtension } from '@nestjs/swagger';

        @Controller('/books')
        @ApiExtension('x-owner', 'catalog')
        @ApiExtension('x-stability', 'stable')
        class BooksController {
          @Get()
          @ApiExtension('x-stability', 'beta')
          findAll() {
            return [];
          }
        }
      `;

      const info = testSetup.getMethodInfo(code);

      expect(info?.extensions).toEqual({
        'x-owner': 'catalog',
        'x-stability': 'beta',
      });
    });

    it('keeps the topmost of repeated keys on one target, as Nest applies it last', () => {
      const code = `
        import { Controller, Get } from '@nestjs/common';
        import { ApiExtension } from '@nestjs/swagger';

        @Controller('/books')
        class BooksController {
          @Get()
          @ApiExtension('x-stability', 'beta')
          @ApiExtension('x-stability', 'stable')
          findAll() {
            return [];
          }
        }
      `;

      const info = testSetup.getMethodInfo(code);

      expect(info?.extensions).toEqual({ 'x-stability': 'beta' });
    });

    it('reads @ApiExtension inside applyDecorators() wrappers', () => {
      const code = `
        import { Controller, Get, applyDecorators } from '@nestjs/common';
        import { ApiExtension } from '@nestjs/swagger';

        const Internal = (team: string) =>
          applyDecorators(ApiExtension('x-internal', true), ApiExtension('x-team', team));

        @Controller('/books')
        class BooksController {
          @Get()
          @Internal('search')
          findAll() {
            return [];
          }
        }
      `;

      const info = testSetup.getMethodInfo(code);

      expect(info?.extensions).toEqual({
        'x-internal': true,
        'x-team': 'search',
      });
    });

    it('ignores names without the x- prefix, which @nestjs/swagger rejects', () => {
      const code = `
        import { Controller, Get } from '@nestjs/common';
        import { ApiExtension } from '@nestjs/swagger';

        @Controller('/books')
        class BooksController {
          @Get()
          @ApiExtension('owner', 'catalog')
          findAll() {
            return [];
          }
        }
      `;

      const info = testSetup.getMethodInfo(code);

      expect(info?.extensions).toEqual({});
    });
  });

  describe('@ApiOperation merging', () => {
    const operationOf = (
      decorators: string,
      options?: ExtractParametersOptions,
      preamble = '',
    ) => {
      const info = testSetup.getMethodInfo(
        `
        import { Controller, Post, applyDecorators } from '@nestjs/common';
        import { ApiOperation } from '@nestjs/swagger';
        ${preamble}

        @Controller('/things')
        class ThingsController {
          @Post()
          ${decorators}
          create() {
            return {};
          }
        }
      `,
        options,
      );
      const operation = info?.operation;
      return operation
        ? {
            summary: Option.getOrUndefined(operation.summary),
            description: Option.getOrUndefined(operation.description),
            operationId: Option.getOrUndefined(operation.operationId),
            deprecated: Option.getOrUndefined(operation.deprecated),
          }
        : undefined;
    };

    const deprecatedMapping: ExtractParametersOptions = {
      expansion: {
        decorators: {
          Deprecated: ({ args: [options] }) => [
            {
              name: 'ApiOperation',
              args: [
                {
                  deprecated: true,
                  description: (options as { description: string }).description,
                },
              ],
            },
          ],
        },
      },
    };

    it('keeps the keys each of several @ApiOperation calls sets', () => {
      expect(
        operationOf(`
          @ApiOperation({ operationId: 'createThing' })
          @ApiOperation({ deprecated: true, description: 'Use v2' })
        `),
      ).toEqual({
        summary: undefined,
        description: 'Use v2',
        operationId: 'createThing',
        deprecated: true,
      });
    });

    it('keeps the topmost value of a key set twice, as Nest applies it last', () => {
      expect(
        operationOf(`
          @ApiOperation({ summary: 'Top', operationId: 'createThing' })
          @ApiOperation({ summary: 'Bottom', description: 'Kept' })
        `),
      ).toEqual({
        summary: 'Top',
        description: 'Kept',
        operationId: 'createThing',
        deprecated: undefined,
      });
    });

    it('keeps a summary set lower down when an upper call sets none', () => {
      expect(
        operationOf(`
          @ApiOperation({ operationId: 'createThing' })
          @ApiOperation({ summary: 'Create a thing' })
        `),
      ).toEqual({
        summary: 'Create a thing',
        description: undefined,
        operationId: 'createThing',
        deprecated: undefined,
      });
    });

    it('merges a mapped decorator below @ApiOperation', () => {
      expect(
        operationOf(
          `
          @ApiOperation({ operationId: 'createThing' })
          @Deprecated({ successor: 'createThingV2', description: 'Use createThingV2' })
        `,
          deprecatedMapping,
        ),
      ).toEqual({
        summary: undefined,
        description: 'Use createThingV2',
        operationId: 'createThing',
        deprecated: true,
      });
    });

    it('merges a mapped decorator above @ApiOperation, the mapped call winning', () => {
      expect(
        operationOf(
          `
          @Deprecated({ successor: 'createThingV2', description: 'Use createThingV2' })
          @ApiOperation({ operationId: 'createThing', description: 'Creates a thing' })
        `,
          deprecatedMapping,
        ),
      ).toEqual({
        summary: undefined,
        description: 'Use createThingV2',
        operationId: 'createThing',
        deprecated: true,
      });
    });

    it('lets the later call of one applyDecorators() list win, as Nest applies it last', () => {
      expect(
        operationOf(
          '@Documented()',
          undefined,
          `const Documented = () =>
            applyDecorators(
              ApiOperation({ summary: 'First', operationId: 'createThing' }),
              ApiOperation({ summary: 'Second' }),
            );`,
        ),
      ).toEqual({
        summary: 'Second',
        description: undefined,
        operationId: 'createThing',
        deprecated: undefined,
      });
    });
  });

  describe('Parameter extraction with descriptions', () => {
    it('should extract query parameters with @ApiQuery descriptions', () => {
      const code = `
        @Controller('/search')
        class SearchController {
          @Get()
          @ApiQuery({ name: 'limit', description: 'Maximum number of results', required: false })
          @ApiQuery({ name: 'offset', description: 'Number of results to skip', required: false })
          search(
            @Query('limit') limit?: number,
            @Query('offset') offset?: number,
          ) {
            return { limit, offset };
          }
        }
      `;

      const info = testSetup.getMethodInfo(code);

      expect(info?.parameters).toHaveLength(2);

      const limitParam = info?.parameters.find((p) => p.name === 'limit');
      expect(limitParam).toBeDefined();
      expect(limitParam?.location).toBe('query');
      expect(Option.getOrNull(limitParam!.description)).toBe(
        'Maximum number of results',
      );
      expect(limitParam?.required).toBe(false);

      const offsetParam = info?.parameters.find((p) => p.name === 'offset');
      expect(offsetParam).toBeDefined();
      expect(Option.getOrNull(offsetParam!.description)).toBe(
        'Number of results to skip',
      );
    });

    it('should extract path parameters with @ApiParam descriptions', () => {
      const code = `
        @Controller('/users')
        class UsersController {
          @Get(':id')
          @ApiParam({ name: 'id', description: 'User unique identifier' })
          getUser(@Param('id') id: string) {
            return { id };
          }
        }
      `;

      const info = testSetup.getMethodInfo(code);

      expect(info?.parameters).toHaveLength(1);
      expect(info?.parameters[0].name).toBe('id');
      expect(info?.parameters[0].location).toBe('path');
      expect(Option.getOrNull(info!.parameters[0].description)).toBe(
        'User unique identifier',
      );
      expect(info?.parameters[0].required).toBe(true);
    });

    it('should handle parameters without descriptions', () => {
      const code = `
        @Controller('/search')
        class SearchController {
          @Get()
          search(@Query('q') query: string) {
            return { query };
          }
        }
      `;

      const info = testSetup.getMethodInfo(code);

      expect(info?.parameters).toHaveLength(1);
      expect(info?.parameters[0].name).toBe('q');
      expect(info?.parameters[0].location).toBe('query');
      expect(Option.isNone(info!.parameters[0].description)).toBe(true);
      expect(info?.parameters[0].required).toBe(true);
    });

    it('should treat query unions with undefined as optional', () => {
      const code = `
        @Controller('/cves')
        class CveController {
          @Get(':code')
          getByCode(
            @Param('code') code: string,
            @Query('requestedLibraryId') requestedLibraryId: string | undefined,
          ) {
            return { code, requestedLibraryId };
          }
        }
      `;

      const info = testSetup.getMethodInfo(code);
      expect(info?.parameters).toHaveLength(2);

      const requestedLibraryIdParam = info?.parameters.find(
        (p) => p.name === 'requestedLibraryId',
      );
      expect(requestedLibraryIdParam).toBeDefined();
      expect(requestedLibraryIdParam?.location).toBe('query');
      expect(requestedLibraryIdParam?.required).toBe(false);
    });

    it('should ignore unnamed @Headers() parameters and keep named headers', () => {
      const code = `
        @Controller('/policies')
        class PoliciesController {
          @Get()
          list(
            @Headers() headers: Record<string, string>,
            @Headers('x-request-id') requestId?: string,
          ) {
            return { headers, requestId };
          }
        }
      `;

      const info = testSetup.getMethodInfo(code);
      expect(info?.parameters).toHaveLength(1);

      expect(info?.parameters[0].name).toBe('x-request-id');
      expect(info?.parameters[0].location).toBe('header');
      expect(info?.parameters[0].required).toBe(false);
    });
  });

  describe('Controller tags extraction', () => {
    it('should fallback to controller name (PascalCase) when no @ApiTags', () => {
      const code = `
        @Controller('/users')
        class UsersController {
          @Get()
          getUsers() {
            return [];
          }
        }
      `;

      const info = testSetup.getMethodInfo(code);

      // Should use PascalCase controller name minus 'Controller' suffix
      expect(info?.controllerTags).toEqual(['Users']);
    });
  });

  describe('@ApiResponse extraction', () => {
    it('should extract multiple @ApiResponse decorators', () => {
      const code = `
        @Controller('/users')
        class UsersController {
          @Get(':id')
          @ApiResponse({ status: 200, description: 'User found', type: UserDto })
          @ApiResponse({ status: 404, description: 'User not found' })
          getUser(@Param('id') id: string) {
            return { id };
          }
        }
      `;

      const info = testSetup.getMethodInfo(code);

      expect(info?.responses).toHaveLength(2);

      const response200 = info?.responses.find((r) => r.statusCode === 200);
      expect(response200).toBeDefined();
      expect(Option.getOrNull(response200!.description)).toBe('User found');
      expect(Option.getOrNull(response200!.type)).toBe('UserDto');
      expect(response200?.isArray).toBe(false);

      const response404 = info?.responses.find((r) => r.statusCode === 404);
      expect(response404).toBeDefined();
      expect(Option.getOrNull(response404!.description)).toBe('User not found');
      expect(Option.isNone(response404!.type)).toBe(true);
    });

    it('should extract array response types', () => {
      const code = `
        @Controller('/users')
        class UsersController {
          @Get()
          @ApiResponse({ status: 200, description: 'List of users', type: [UserDto] })
          getUsers() {
            return [];
          }
        }
      `;

      const info = testSetup.getMethodInfo(code);

      expect(info?.responses).toHaveLength(1);
      expect(info?.responses[0].statusCode).toBe(200);
      expect(Option.getOrNull(info!.responses[0].type)).toBe('UserDto');
      expect(info?.responses[0].isArray).toBe(true);
    });

    it('should return empty array when no @ApiResponse decorators', () => {
      const code = `
        @Controller('/users')
        class UsersController {
          @Get()
          getUsers() {
            return [];
          }
        }
      `;

      const info = testSetup.getMethodInfo(code);

      expect(info?.responses).toEqual([]);
    });

    it('should extract @ApiResponse with HttpStatus enum', () => {
      const code = `
        @Controller('/policies')
        class PolicyController {
          @Post()
          @ApiResponse({ status: HttpStatus.CONFLICT, type: ConflictError })
          createPolicy() {
            return {};
          }
        }
      `;

      const info = testSetup.getMethodInfo(code);

      expect(info?.responses).toHaveLength(1);
      expect(info?.responses[0].statusCode).toBe(409);
      expect(Option.getOrNull(info!.responses[0].type)).toBe('ConflictError');
    });

    it('should extract @ApiResponse with HttpStatus.NOT_FOUND', () => {
      const code = `
        @Controller('/users')
        class UsersController {
          @Get(':id')
          @ApiResponse({ status: HttpStatus.NOT_FOUND, description: 'User not found' })
          getUser(@Param('id') id: string) {
            return {};
          }
        }
      `;

      const info = testSetup.getMethodInfo(code);

      expect(info?.responses).toHaveLength(1);
      expect(info?.responses[0].statusCode).toBe(404);
      expect(Option.getOrNull(info!.responses[0].description)).toBe(
        'User not found',
      );
    });
  });

  describe('@HttpCode extraction', () => {
    it('should extract numeric @HttpCode', () => {
      const code = `
        @Controller('/users')
        class UsersController {
          @Post()
          @HttpCode(201)
          createUser() {
            return {};
          }
        }
      `;

      const info = testSetup.getMethodInfo(code);

      expect(Option.isSome(info!.httpCode)).toBe(true);
      expect(Option.getOrNull(info!.httpCode)).toBe(201);
    });

    it('should extract @HttpCode with HttpStatus enum', () => {
      const code = `
        @Controller('/users')
        class UsersController {
          @Delete(':id')
          @HttpCode(HttpStatus.NO_CONTENT)
          deleteUser(@Param('id') id: string) {
            return;
          }
        }
      `;

      const info = testSetup.getMethodInfo(code);

      expect(Option.isSome(info!.httpCode)).toBe(true);
      expect(Option.getOrNull(info!.httpCode)).toBe(204);
    });

    it('should extract @HttpCode with HttpStatus.CREATED', () => {
      const code = `
        @Controller('/users')
        class UsersController {
          @Post()
          @HttpCode(HttpStatus.CREATED)
          createUser() {
            return {};
          }
        }
      `;

      const info = testSetup.getMethodInfo(code);

      expect(Option.isSome(info!.httpCode)).toBe(true);
      expect(Option.getOrNull(info!.httpCode)).toBe(201);
    });

    it('should return None when no @HttpCode decorator', () => {
      const code = `
        @Controller('/users')
        class UsersController {
          @Get()
          getUsers() {
            return [];
          }
        }
      `;

      const info = testSetup.getMethodInfo(code);

      expect(Option.isNone(info!.httpCode)).toBe(true);
    });
  });

  describe('@ApiConsumes extraction', () => {
    it('should extract single content type from @ApiConsumes', () => {
      const code = `
        @Controller('/files')
        class FilesController {
          @Post('upload')
          @ApiConsumes('multipart/form-data')
          uploadFile() {
            return { success: true };
          }
        }
      `;

      const info = testSetup.getMethodInfo(code);

      expect(info?.consumes).toEqual(['multipart/form-data']);
    });

    it('should extract multiple content types from @ApiConsumes', () => {
      const code = `
        @Controller('/data')
        class DataController {
          @Post()
          @ApiConsumes('application/json', 'application/xml')
          createData() {
            return {};
          }
        }
      `;

      const info = testSetup.getMethodInfo(code);

      expect(info?.consumes).toEqual(['application/json', 'application/xml']);
    });

    it('should return empty array when no @ApiConsumes decorator', () => {
      const code = `
        @Controller('/users')
        class UsersController {
          @Post()
          createUser() {
            return {};
          }
        }
      `;

      const info = testSetup.getMethodInfo(code);

      expect(info?.consumes).toEqual([]);
    });
  });

  describe('@ApiProduces extraction', () => {
    it('should extract single content type from @ApiProduces', () => {
      const code = `
        @Controller('/reports')
        class ReportsController {
          @Get('pdf')
          @ApiProduces('application/pdf')
          getPdfReport() {
            return {};
          }
        }
      `;

      const info = testSetup.getMethodInfo(code);

      expect(info?.produces).toEqual(['application/pdf']);
    });

    it('should extract multiple content types from @ApiProduces', () => {
      const code = `
        @Controller('/export')
        class ExportController {
          @Get()
          @ApiProduces('application/json', 'text/csv', 'application/xml')
          exportData() {
            return {};
          }
        }
      `;

      const info = testSetup.getMethodInfo(code);

      expect(info?.produces).toEqual([
        'application/json',
        'text/csv',
        'application/xml',
      ]);
    });

    it('should return empty array when no @ApiProduces decorator', () => {
      const code = `
        @Controller('/users')
        class UsersController {
          @Get()
          getUsers() {
            return [];
          }
        }
      `;

      const info = testSetup.getMethodInfo(code);

      expect(info?.produces).toEqual([]);
    });
  });

  describe('Multipart form data with multiple files', () => {
    it('should extract @ApiConsumes with multipart/form-data', () => {
      const code = `
        @Controller('/upload')
        class UploadController {
          @Post('multiple')
          @ApiConsumes('multipart/form-data')
          uploadMultiple(@Body() dto: MultiFileUploadDto) {
            return { success: true };
          }
        }
      `;

      const info = testSetup.getMethodInfo(code);

      expect(info?.consumes).toEqual(['multipart/form-data']);
      expect(info?.parameters).toHaveLength(1);
      expect(info?.parameters[0].location).toBe('body');
      expect(info?.parameters[0].tsType).toBe('MultiFileUploadDto');
    });

    it('should extract multiple content types from @ApiConsumes for file upload', () => {
      const code = `
        @Controller('/upload')
        class UploadController {
          @Post('flexible')
          @ApiConsumes('multipart/form-data', 'application/octet-stream')
          uploadFlexible(@Body() file: Buffer) {
            return { success: true };
          }
        }
      `;

      const info = testSetup.getMethodInfo(code);

      expect(info?.consumes).toEqual([
        'multipart/form-data',
        'application/octet-stream',
      ]);
    });
  });

  describe('Built-in generic types handling', () => {
    it('should NOT return just "Array" for Array<string> (would create broken ref)', () => {
      const code = `
        @Controller('/items')
        class ItemsController {
          @Post('batch')
          createBatch(@Body() ids: Array<string>) {
            return { ids };
          }
        }
      `;

      const info = testSetup.getMethodInfo(code);

      expect(info?.parameters).toHaveLength(1);
      // TypeScript may normalize Array<string> to string[], either is acceptable
      // What's NOT acceptable is just "Array" (which would create a broken $ref)
      expect(info?.parameters[0].tsType).not.toBe('Array');
      expect(['Array<string>', 'string[]']).toContain(
        info?.parameters[0].tsType,
      );
    });

    it('should preserve string[] array syntax', () => {
      const code = `
        @Controller('/items')
        class ItemsController {
          @Post('batch')
          createBatch(@Body() ids: string[]) {
            return { ids };
          }
        }
      `;

      const info = testSetup.getMethodInfo(code);

      expect(info?.parameters).toHaveLength(1);
      expect(info?.parameters[0].tsType).toBe('string[]');
    });

    it('should NOT return just "Array" for Array<UserDto> (would create broken ref)', () => {
      const code = `
        @Controller('/users')
        class UsersController {
          @Post('batch')
          createBatch(@Body() users: Array<UserDto>) {
            return { users };
          }
        }
      `;

      const info = testSetup.getMethodInfo(code);

      expect(info?.parameters).toHaveLength(1);
      // TypeScript may normalize Array<UserDto> to UserDto[], either is acceptable
      // What's NOT acceptable is just "Array" (which would create a broken $ref)
      expect(info?.parameters[0].tsType).not.toBe('Array');
      expect(['Array<UserDto>', 'UserDto[]']).toContain(
        info?.parameters[0].tsType,
      );
    });

    it('should NOT return just "Record" for Record<string, number> (would create broken ref)', () => {
      const code = `
        @Controller('/stats')
        class StatsController {
          @Post()
          updateStats(@Body() data: Record<string, number>) {
            return data;
          }
        }
      `;

      const info = testSetup.getMethodInfo(code);

      expect(info?.parameters).toHaveLength(1);
      // Should NOT be just "Record" (which would create a broken $ref)
      expect(info?.parameters[0].tsType).not.toBe('Record');
      expect(info?.parameters[0].tsType).toContain('Record');
    });

    it('should NOT return just "Partial" for Partial<UserDto> (would create broken ref)', () => {
      const code = `
        @Controller('/users')
        class UsersController {
          @Patch(':id')
          updateUser(@Param('id') id: string, @Body() data: Partial<UserDto>) {
            return data;
          }
        }
      `;

      const info = testSetup.getMethodInfo(code);

      const bodyParam = info?.parameters.find((p) => p.location === 'body');
      // Should NOT be just "Partial" (which would create a broken $ref)
      expect(bodyParam?.tsType).not.toBe('Partial');
    });

    it('should NOT return just "Map" for Map<string, UserDto> (would create broken ref)', () => {
      const code = `
        @Controller('/cache')
        class CacheController {
          @Post()
          setCache(@Body() data: Map<string, UserDto>) {
            return {};
          }
        }
      `;

      const info = testSetup.getMethodInfo(code);

      expect(info?.parameters).toHaveLength(1);
      // Should NOT be just "Map" (which would create a broken $ref)
      expect(info?.parameters[0].tsType).not.toBe('Map');
    });
  });

  describe('Import alias resolution', () => {
    it('should use original type name for aliased imports', () => {
      // Create a multi-file project to test import aliases
      const project = new Project({
        useInMemoryFileSystem: true,
        compilerOptions: {
          target: ScriptTarget.Latest,
          experimentalDecorators: true,
          emitDecoratorMetadata: true,
        },
      });

      // Create the original DTO file
      project.createSourceFile(
        'dto/user.dto.ts',
        `
        export class UserDto {
          id: string;
          name: string;
        }
      `,
      );

      // Create controller that imports with alias
      const controllerFile = project.createSourceFile(
        'controllers/user.controller.ts',
        `
        import { UserDto as UserRequestDto } from '../dto/user.dto';

        @Controller('/users')
        class UsersController {
          @Post()
          createUser(@Body() dto: UserRequestDto) {
            return dto;
          }
        }
      `,
      );

      const controller = controllerFile.getClasses()[0];
      const method = controller.getMethods()[0];
      const result = getMethodInfo(controller, method);

      expect(Option.isSome(result)).toBe(true);
      const info = Option.getOrThrow(result);

      expect(info.parameters).toHaveLength(1);
      // Should use the ORIGINAL name (UserDto), not the alias (UserRequestDto)
      expect(info.parameters[0].tsType).toBe('UserDto');
    });

    it('should handle non-aliased imports normally', () => {
      const project = new Project({
        useInMemoryFileSystem: true,
        compilerOptions: {
          target: ScriptTarget.Latest,
          experimentalDecorators: true,
          emitDecoratorMetadata: true,
        },
      });

      // Create the original DTO file
      project.createSourceFile(
        'dto/user.dto.ts',
        `
        export class UserDto {
          id: string;
          name: string;
        }
      `,
      );

      // Create controller with normal import (no alias)
      const controllerFile = project.createSourceFile(
        'controllers/user.controller.ts',
        `
        import { UserDto } from '../dto/user.dto';

        @Controller('/users')
        class UsersController {
          @Post()
          createUser(@Body() dto: UserDto) {
            return dto;
          }
        }
      `,
      );

      const controller = controllerFile.getClasses()[0];
      const method = controller.getMethods()[0];
      const result = getMethodInfo(controller, method);

      expect(Option.isSome(result)).toBe(true);
      const info = Option.getOrThrow(result);

      expect(info.parameters).toHaveLength(1);
      expect(info.parameters[0].tsType).toBe('UserDto');
    });

    it('should preserve aliased generic return type names to avoid collisions', () => {
      const project = new Project({
        useInMemoryFileSystem: true,
        compilerOptions: {
          target: ScriptTarget.Latest,
          experimentalDecorators: true,
          emitDecoratorMetadata: true,
        },
      });

      project.createSourceFile(
        'dto/user-response.ts',
        `
        export class UserDto {
          id: string;
        }

        export type Response<T> = {
          kind: 'user';
          data: T;
        };
      `,
      );

      project.createSourceFile(
        'dto/admin-response.ts',
        `
        export class AdminDto {
          id: string;
        }

        export type Response<T> = {
          kind: 'admin';
          data: T;
        };
      `,
      );

      const controllerFile = project.createSourceFile(
        'controllers/user.controller.ts',
        `
        import { Response as UserResponse, UserDto } from '../dto/user-response';
        import { Response as AdminResponse, AdminDto } from '../dto/admin-response';

        @Controller('/users')
        class UsersController {
          @Get('user')
          getUser(): UserResponse<UserDto> {
            return {} as unknown as UserResponse<UserDto>;
          }

          @Get('admin')
          getAdmin(): AdminResponse<AdminDto> {
            return {} as unknown as AdminResponse<AdminDto>;
          }
        }
      `,
      );

      const controller = controllerFile.getClasses()[0];
      const userMethod = controller.getMethodOrThrow('getUser');
      const adminMethod = controller.getMethodOrThrow('getAdmin');

      const userResult = getMethodInfo(controller, userMethod);
      const adminResult = getMethodInfo(controller, adminMethod);

      expect(Option.isSome(userResult)).toBe(true);
      expect(Option.isSome(adminResult)).toBe(true);

      const userInfo = Option.getOrThrow(userResult);
      const adminInfo = Option.getOrThrow(adminResult);

      expect(Option.getOrNull(userInfo.returnType.type)).toBe(
        'UserResponse<UserDto>',
      );
      expect(Option.getOrNull(adminInfo.returnType.type)).toBe(
        'AdminResponse<AdminDto>',
      );
      expect(Option.getOrNull(userInfo.returnType.type)).not.toBe(
        Option.getOrNull(adminInfo.returnType.type),
      );
    });

    it('should resolve external namespace return types to a node_modules file path', () => {
      const project = new Project({
        useInMemoryFileSystem: true,
        compilerOptions: {
          target: ScriptTarget.Latest,
          experimentalDecorators: true,
          emitDecoratorMetadata: true,
        },
      });

      const controllerFile = project.createSourceFile(
        'controllers/jira.controller.ts',
        `
        import * as JiraApi from 'jira-client';

        @Controller('/jira')
        class JiraController {
          @Get()
          getProjects(): Promise<JiraApi.JsonResponse> {
            return {} as unknown as Promise<JiraApi.JsonResponse>;
          }
        }
      `,
      );

      const controller = controllerFile.getClasses()[0];
      const method = controller.getMethods()[0];
      const result = getMethodInfo(controller, method);

      expect(Option.isSome(result)).toBe(true);
      const info = Option.getOrThrow(result);

      expect(Option.getOrNull(info.returnType.type)).toBe('JsonResponse');
      expect(Option.getOrNull(info.returnType.filePath)).toContain(
        '/node_modules/jira-client/',
      );
    });

    it('should prefer local alias declaration path over lib declarations for aliased array return types', () => {
      const project = new Project({
        useInMemoryFileSystem: true,
        compilerOptions: {
          target: ScriptTarget.Latest,
          experimentalDecorators: true,
          emitDecoratorMetadata: true,
        },
      });

      project.createSourceFile(
        'dto/library.dto.ts',
        `
        export class LibraryVersionDto {
          id: string;
        }

        export type GetAllLibraryVersionsResponse = LibraryVersionDto[];
      `,
      );

      const controllerFile = project.createSourceFile(
        'controllers/library.controller.ts',
        `
        import { GetAllLibraryVersionsResponse } from '../dto/library.dto';

        @Controller('/libs')
        class LibraryController {
          @Get(':id/versions')
          getVersions(): Promise<GetAllLibraryVersionsResponse> {
            return [] as unknown as Promise<GetAllLibraryVersionsResponse>;
          }
        }
      `,
      );

      const controller = controllerFile.getClasses()[0];
      const method = controller.getMethods()[0];
      const result = getMethodInfo(controller, method);

      expect(Option.isSome(result)).toBe(true);
      const info = Option.getOrThrow(result);

      expect(Option.getOrNull(info.returnType.type)).toBe(
        'GetAllLibraryVersionsResponse',
      );
      expect(Option.getOrNull(info.returnType.filePath)).toContain(
        '/dto/library.dto.ts',
      );
    });
  });

  describe('Query DTO inlining', () => {
    it('should expand @Query() DTO properties into individual parameters by default', () => {
      const project = new Project({
        useInMemoryFileSystem: true,
        compilerOptions: {
          target: ScriptTarget.Latest,
          experimentalDecorators: true,
          emitDecoratorMetadata: true,
        },
      });

      // Create a pagination DTO
      project.createSourceFile(
        'dto/pagination.dto.ts',
        `
        export class PaginationDto {
          page?: number;
          limit?: number;
        }
      `,
      );

      // Create controller using @Query() with DTO
      const controllerFile = project.createSourceFile(
        'controllers/items.controller.ts',
        `
        import { PaginationDto } from '../dto/pagination.dto';

        @Controller('/items')
        class ItemsController {
          @Get()
          findAll(@Query() pagination: PaginationDto) {
            return [];
          }
        }
      `,
      );

      const controller = controllerFile.getClasses()[0];
      const method = controller.getMethods()[0];
      const result = getMethodInfo(controller, method);

      expect(Option.isSome(result)).toBe(true);
      const info = Option.getOrThrow(result);

      // Should have expanded to 2 individual query parameters
      expect(info.parameters).toHaveLength(2);

      const pageParam = info.parameters.find((p) => p.name === 'page');
      const limitParam = info.parameters.find((p) => p.name === 'limit');

      expect(pageParam).toBeDefined();
      expect(pageParam?.location).toBe('query');
      expect(pageParam?.tsType).toBe('number');
      expect(pageParam?.required).toBe(false); // Optional

      expect(limitParam).toBeDefined();
      expect(limitParam?.location).toBe('query');
      expect(limitParam?.tsType).toBe('number');
      expect(limitParam?.required).toBe(false); // Optional
    });

    it('should NOT expand @Query("name") with explicit parameter name', () => {
      const project = new Project({
        useInMemoryFileSystem: true,
        compilerOptions: {
          target: ScriptTarget.Latest,
          experimentalDecorators: true,
          emitDecoratorMetadata: true,
        },
      });

      project.createSourceFile(
        'dto/pagination.dto.ts',
        `
        export class PaginationDto {
          page?: number;
          limit?: number;
        }
      `,
      );

      const controllerFile = project.createSourceFile(
        'controllers/items.controller.ts',
        `
        import { PaginationDto } from '../dto/pagination.dto';

        @Controller('/items')
        class ItemsController {
          @Get()
          findAll(@Query('filter') filter: PaginationDto) {
            return [];
          }
        }
      `,
      );

      const controller = controllerFile.getClasses()[0];
      const method = controller.getMethods()[0];
      const result = getMethodInfo(controller, method);

      expect(Option.isSome(result)).toBe(true);
      const info = Option.getOrThrow(result);

      // Should keep as single parameter (explicit name)
      expect(info.parameters).toHaveLength(1);
      expect(info.parameters[0].name).toBe('filter');
      expect(info.parameters[0].tsType).toBe('PaginationDto');
    });

    it('should keep @Query() as schema ref when query.style is "ref"', () => {
      const project = new Project({
        useInMemoryFileSystem: true,
        compilerOptions: {
          target: ScriptTarget.Latest,
          experimentalDecorators: true,
          emitDecoratorMetadata: true,
        },
      });

      project.createSourceFile(
        'dto/pagination.dto.ts',
        `
        export class PaginationDto {
          page?: number;
          limit?: number;
        }
      `,
      );

      const controllerFile = project.createSourceFile(
        'controllers/items.controller.ts',
        `
        import { PaginationDto } from '../dto/pagination.dto';

        @Controller('/items')
        class ItemsController {
          @Get()
          findAll(@Query() pagination: PaginationDto) {
            return [];
          }
        }
      `,
      );

      const controller = controllerFile.getClasses()[0];
      const method = controller.getMethods()[0];
      const result = getMethodInfo(controller, method, {
        query: { style: 'ref' },
      });

      expect(Option.isSome(result)).toBe(true);
      const info = Option.getOrThrow(result);

      // Should keep as single parameter with DTO type (schema ref behavior)
      expect(info.parameters).toHaveLength(1);
      expect(info.parameters[0].name).toBe('pagination');
      expect(info.parameters[0].tsType).toBe('PaginationDto');
      expect(info.parameters[0].location).toBe('query');
    });

    it('should not reuse cached params across different query styles', () => {
      const project = new Project({
        useInMemoryFileSystem: true,
        compilerOptions: {
          target: ScriptTarget.Latest,
          experimentalDecorators: true,
          emitDecoratorMetadata: true,
        },
      });

      project.createSourceFile(
        'dto/pagination.dto.ts',
        `
        export class PaginationDto {
          page?: number;
          limit?: number;
        }
      `,
      );

      const controllerFile = project.createSourceFile(
        'controllers/items.controller.ts',
        `
        import { PaginationDto } from '../dto/pagination.dto';

        @Controller('/items')
        class ItemsController {
          @Get()
          findAll(@Query() pagination: PaginationDto) {
            return [];
          }
        }
      `,
      );

      const controller = controllerFile.getClasses()[0];
      const method = controller.getMethods()[0];

      const inlineResult = getMethodInfo(controller, method);
      expect(Option.isSome(inlineResult)).toBe(true);
      const inlineInfo = Option.getOrThrow(inlineResult);
      expect(inlineInfo.parameters).toHaveLength(2);

      const refResult = getMethodInfo(controller, method, {
        query: { style: 'ref' },
      });
      expect(Option.isSome(refResult)).toBe(true);
      const refInfo = Option.getOrThrow(refResult);
      expect(refInfo.parameters).toHaveLength(1);
      expect(refInfo.parameters[0].name).toBe('pagination');
      expect(refInfo.parameters[0].tsType).toBe('PaginationDto');
    });

    it('should NOT expand primitive types', () => {
      const code = `
        @Controller('/search')
        class SearchController {
          @Get()
          search(@Query() query: string) {
            return { query };
          }
        }
      `;

      const info = testSetup.getMethodInfo(code);

      expect(info?.parameters).toHaveLength(1);
      expect(info?.parameters[0].name).toBe('query');
      expect(info?.parameters[0].tsType).toBe('string');
    });

    it('should handle DTO with required and optional properties', () => {
      const project = new Project({
        useInMemoryFileSystem: true,
        compilerOptions: {
          target: ScriptTarget.Latest,
          experimentalDecorators: true,
          emitDecoratorMetadata: true,
        },
      });

      project.createSourceFile(
        'dto/filter.dto.ts',
        `
        export class FilterDto {
          search: string;
          sortBy?: string;
          order?: 'asc' | 'desc';
        }
      `,
      );

      const controllerFile = project.createSourceFile(
        'controllers/items.controller.ts',
        `
        import { FilterDto } from '../dto/filter.dto';

        @Controller('/items')
        class ItemsController {
          @Get()
          findAll(@Query() filter: FilterDto) {
            return [];
          }
        }
      `,
      );

      const controller = controllerFile.getClasses()[0];
      const method = controller.getMethods()[0];
      const result = getMethodInfo(controller, method);

      expect(Option.isSome(result)).toBe(true);
      const info = Option.getOrThrow(result);

      expect(info.parameters).toHaveLength(3);

      const searchParam = info.parameters.find((p) => p.name === 'search');
      expect(searchParam?.required).toBe(true);
      expect(searchParam?.tsType).toBe('string');

      const sortByParam = info.parameters.find((p) => p.name === 'sortBy');
      expect(sortByParam?.required).toBe(false);
      expect(sortByParam?.tsType).toBe('string');

      const orderParam = info.parameters.find((p) => p.name === 'order');
      expect(orderParam?.required).toBe(false);
    });

    it('should treat inline object query DTO properties as optional', () => {
      const project = new Project({
        useInMemoryFileSystem: true,
        compilerOptions: {
          target: ScriptTarget.Latest,
          experimentalDecorators: true,
          emitDecoratorMetadata: true,
        },
      });

      project.createSourceFile(
        'dto/query.dto.ts',
        `
        export class QueryDto {
          page?: number;
          sort: { field: string; order: 'asc' | 'desc' };
        }
      `,
      );

      const controllerFile = project.createSourceFile(
        'controllers/items.controller.ts',
        `
        import { QueryDto } from '../dto/query.dto';

        @Controller('/items')
        class ItemsController {
          @Get()
          findAll(@Query() query: QueryDto) {
            return [];
          }
        }
      `,
      );

      const controller = controllerFile.getClasses()[0];
      const method = controller.getMethods()[0];
      const result = getMethodInfo(controller, method);

      expect(Option.isSome(result)).toBe(true);
      const info = Option.getOrThrow(result);

      expect(info.parameters).toHaveLength(2);

      const sortParam = info.parameters.find((p) => p.name === 'sort');
      expect(sortParam).toBeDefined();
      expect(sortParam?.location).toBe('query');
      expect(sortParam?.required).toBe(false);
    });

    it('should handle mixed @Query() DTO and @Query("name") params', () => {
      const project = new Project({
        useInMemoryFileSystem: true,
        compilerOptions: {
          target: ScriptTarget.Latest,
          experimentalDecorators: true,
          emitDecoratorMetadata: true,
        },
      });

      project.createSourceFile(
        'dto/pagination.dto.ts',
        `
        export class PaginationDto {
          page?: number;
          limit?: number;
        }
      `,
      );

      const controllerFile = project.createSourceFile(
        'controllers/items.controller.ts',
        `
        import { PaginationDto } from '../dto/pagination.dto';

        @Controller('/items')
        class ItemsController {
          @Get()
          findAll(
            @Query() pagination: PaginationDto,
            @Query('search') search?: string
          ) {
            return [];
          }
        }
      `,
      );

      const controller = controllerFile.getClasses()[0];
      const method = controller.getMethods()[0];
      const result = getMethodInfo(controller, method);

      expect(Option.isSome(result)).toBe(true);
      const info = Option.getOrThrow(result);

      // Should have 3 params: page, limit (from DTO), and search (explicit)
      expect(info.parameters).toHaveLength(3);

      expect(info.parameters.some((p) => p.name === 'page')).toBe(true);
      expect(info.parameters.some((p) => p.name === 'limit')).toBe(true);
      expect(info.parameters.some((p) => p.name === 'search')).toBe(true);
    });
  });

  describe('Enum parameter types', () => {
    let setup: TestSetup;

    beforeEach(() => {
      setup = new TestSetup();
    });

    const enumProject = () =>
      new Project({
        useInMemoryFileSystem: true,
        compilerOptions: {
          target: ScriptTarget.Latest,
          experimentalDecorators: true,
          emitDecoratorMetadata: true,
        },
      });

    it('should name a single-member enum param after the enum, not its member', () => {
      // TypeScript collapses the declared type to the member literal, so the
      // type symbol is the member (Email) rather than the enum (Channel).
      const info = setup.getMethodInfo(`
        enum Channel {
          Email = 'email'
        }

        @Controller('/notifications')
        class NotificationsController {
          @Get()
          findAll(@Query('channel') channel: Channel) {
            return [];
          }
        }
      `);

      expect(info?.parameters[0].tsType).toBe('Channel');
    });

    it('should name a multi-member enum param after the enum', () => {
      const info = setup.getMethodInfo(`
        enum Channel {
          Email = 'email',
          Sms = 'sms'
        }

        @Controller('/notifications')
        class NotificationsController {
          @Get()
          findAll(@Query('channel') channel: Channel) {
            return [];
          }
        }
      `);

      expect(info?.parameters[0].tsType).toBe('Channel');
    });

    it('should name a single-member numeric enum path param after the enum', () => {
      const info = setup.getMethodInfo(`
        enum Tier {
          Free = 0
        }

        @Controller('/accounts')
        class AccountsController {
          @Get(':tier')
          findByTier(@Param('tier') tier: Tier) {
            return [];
          }
        }
      `);

      expect(info?.parameters[0].tsType).toBe('Tier');
    });

    it('should use the original enum name for an aliased single-member enum import', () => {
      const project = enumProject();

      project.createSourceFile(
        'dto/channel.enum.ts',
        `
        export enum Channel {
          Email = 'email'
        }
      `,
      );

      const controllerFile = project.createSourceFile(
        'controllers/notification.controller.ts',
        `
        import { Channel as DeliveryChannel } from '../dto/channel.enum';

        @Controller('/notifications')
        class NotificationsController {
          @Get()
          findAll(@Query('channel') channel: DeliveryChannel) {
            return [];
          }
        }
      `,
      );

      const controller = controllerFile.getClasses()[0];
      const method = controller.getMethods()[0];
      const info = Option.getOrThrow(getMethodInfo(controller, method));

      expect(info.parameters[0].tsType).toBe('Channel');
    });
  });
});
