import { OmitType, PartialType } from '@nestjs/mapped-types';
import { CreateNoteDto } from './create-note.dto.js';

// Update e `id` pathano jabe na (id body te noy, URL e thake), tai OmitType diye bad dilam.
export class UpdateNoteDto extends PartialType(OmitType(CreateNoteDto, ['id'] as const)) { }
