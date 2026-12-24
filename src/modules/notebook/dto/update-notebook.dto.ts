import { OmitType, PartialType } from '@nestjs/mapped-types';
import { CreateNotebookDto } from './create-notebook.dto.js';

/**
 * Notebook update e shob field optional (PartialType).
 * `id` bad (OmitType): id URL e thake, body te bodlano jabe na.
 */
export class UpdateNotebookDto extends PartialType(OmitType(CreateNotebookDto, ['id'] as const)) { }
