## 0.12.1

### Patch Changes

- Several `@ApiOperation` decorators on one method now merge like @nestjs/swagger: the topmost wins each key it sets, and keys set by only one are kept. This includes `@ApiOperation` calls a custom decorator maps to through `options.decorators`, which merge as if written in its place.
