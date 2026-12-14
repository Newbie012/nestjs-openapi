import { surface } from '../harness.js';

const contract = surface(import.meta.url);

/**
 * How @nestjs/swagger combines what a controller and its methods declare:
 * tags, content types and responses of the controller join the method's (a
 * response of the same status merges field by field), a method's
 * `@ApiExtension` wins over the controller's, the topmost decorator wins
 * over the ones below it, a method's `@ApiQuery` replaces the controller's of
 * the same name, an `@ApiResponse` without a status is the `default`
 * response, and `@All()` documents every HTTP method
 */
contract('decorator-merging', {
  spec: 'https://spec.openapis.org/oas/v3.0.3#operation-object',
  config: {
    files: { entry: 'src/app.module.ts', dtoGlob: 'src/**/*.dto.ts' },
    openapi: { info: { title: 'Decorator Merging API', version: '1.0.0' } },
  },
  source: {
    'src/thing.dto.ts': `
export class ThingDto {
  id: string;
}
`,
    'src/things.controller.ts': `
import { All, Body, Controller, Get, Post } from '@nestjs/common';
import {
  ApiConsumes,
  ApiExtension,
  ApiProduces,
  ApiQuery,
  ApiResponse,
  ApiTags,
} from '@nestjs/swagger';
import { ThingDto } from './thing.dto.js';

@ApiTags('Things')
@ApiConsumes('application/json')
@ApiProduces('application/json')
@ApiResponse({ status: 401, description: 'Unauthorized' })
@ApiResponse({ status: 200, description: 'From the controller' })
@ApiExtension('x-scope', 'controller')
@ApiExtension('x-only-controller', true)
@ApiQuery({ name: 'q', description: 'From the controller' })
@Controller('things')
export class ThingsController {
  @Get('one')
  @ApiTags('One')
  @ApiProduces('text/csv')
  @ApiResponse({ status: 200, type: ThingDto })
  @ApiExtension('x-scope', 'method')
  @ApiExtension('x-order', 'top')
  @ApiExtension('x-order', 'bottom')
  @ApiQuery({ name: 'q', description: 'From the method' })
  one(): ThingDto {
    return new ThingDto();
  }

  @Post('two')
  @ApiConsumes('text/plain')
  @ApiResponse({ description: 'Anything else' })
  two(@Body() body: ThingDto): ThingDto {
    return body;
  }

  @All('any')
  any(): ThingDto {
    return new ThingDto();
  }
}
`,
    'src/app.module.ts': `
import { Module } from '@nestjs/common';
import { ThingsController } from './things.controller.js';

@Module({ controllers: [ThingsController] })
export class AppModule {}
`,
  },
});

/**
 * Every `@ApiOperation` on a method merges like @nestjs/swagger: the topmost
 * call wins each key it sets, keys set by only one call are kept, and a call
 * a custom decorator maps to merges as if written in its place
 */
contract('api-operation-merging', {
  spec: 'https://spec.openapis.org/oas/v3.0.3#operation-object',
  config: {
    files: { entry: 'src/app.module.ts' },
    openapi: { info: { title: 'ApiOperation Merging API', version: '1.0.0' } },
    options: {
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
  },
  source: {
    'src/deprecated.decorator.ts': `
import { SetMetadata } from '@nestjs/common';

export const Deprecated = (options: { successor: string; description: string }) =>
  SetMetadata('deprecated', options);
`,
    'src/things.controller.ts': `
import { Controller, Delete, Get, Patch, Post } from '@nestjs/common';
import { ApiOperation } from '@nestjs/swagger';
import { Deprecated } from './deprecated.decorator.js';

@Controller('things')
export class ThingsController {
  @Get()
  @ApiOperation({ operationId: 'listThings' })
  @ApiOperation({ deprecated: true, description: 'Lists every thing' })
  list(): string[] {
    return [];
  }

  @Patch()
  @ApiOperation({ summary: 'Upper', operationId: 'updateThing' })
  @ApiOperation({ summary: 'Lower', description: 'Updates a thing' })
  update(): string {
    return '';
  }

  @Post()
  @ApiOperation({ operationId: 'createThing' })
  @Deprecated({ successor: 'createThingV2', description: 'Use createThingV2' })
  create(): string {
    return '';
  }

  @Delete()
  @Deprecated({ successor: 'removeThingV2', description: 'Use removeThingV2' })
  @ApiOperation({ operationId: 'removeThing', summary: 'Remove a thing' })
  remove(): string {
    return '';
  }
}
`,
    'src/app.module.ts': `
import { Module } from '@nestjs/common';
import { ThingsController } from './things.controller.js';

@Module({ controllers: [ThingsController] })
export class AppModule {}
`,
  },
});
