import { IsBoolean, IsNotEmpty, IsOptional, IsString, IsUUID } from 'class-validator';

/**
 * ক্লায়েন্ট থেকে এনক্রিপ্টেড নোট তৈরির জন্য ডাটা ভ্যালিডেশন DTO।
 */
export class CreateNoteDto {
    // Client (mobile) er toiri UUID. Offline e note banale mobile nijei id baniye pathay.
    // Same id diye request retry hole server notun note banay na, ager ta-i ferot dey (idempotent).
    @IsUUID()
    @IsOptional()
    id?: string;

    // নোটের টাইটেল (must)
    @IsString()
    @IsNotEmpty()
    title: string;

    // নোটের আসল কনটেন্ট (must)
    @IsString()
    @IsNotEmpty()
    content: string;

    // কাস্টম ব্যাকগ্রাউন্ড কালার (optional)
    @IsString()
    @IsOptional()
    color?: string;

    // পিন করা নোট কি না (optional)
    @IsBoolean()
    @IsOptional()
    isPinned?: boolean;

    // সংশ্লিষ্ট নোটবুকের আইডি (optional)
    @IsString()
    @IsOptional()
    notebookId?: string;
}