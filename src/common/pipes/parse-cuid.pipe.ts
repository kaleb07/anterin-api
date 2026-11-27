import { Injectable, NotFoundException, type PipeTransform } from '@nestjs/common';

const CUID = /^c[a-z0-9]{20,32}$/;

/** Param `:id` harus cuid; selain itu 404 (tidak membedakan "format salah" vs "tidak ada"). */
@Injectable()
export class ParseCuidPipe implements PipeTransform<string, string> {
  transform(value: string): string {
    if (typeof value !== 'string' || !CUID.test(value)) throw new NotFoundException();
    return value;
  }
}
