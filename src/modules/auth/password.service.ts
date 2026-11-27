import { Injectable } from '@nestjs/common';
import { type Options, hash, verify } from '@node-rs/argon2';

/** argon2id, parameter minimum OWASP (m=19 MiB, t=2, p=1). `Algorithm.Argon2id` = 2 (const enum). */
const ARGON2_OPTIONS: Options = {
  algorithm: 2,
  memoryCost: 19_456,
  timeCost: 2,
  parallelism: 1,
};

@Injectable()
export class PasswordService {
  private dummyHash?: Promise<string>;

  hash(password: string): Promise<string> {
    return hash(password, ARGON2_OPTIONS);
  }

  async verify(passwordHash: string, password: string): Promise<boolean> {
    try {
      return await verify(passwordHash, password);
    } catch {
      return false;
    }
  }

  /**
   * Untuk email yang tidak terdaftar: tetap jalankan verifikasi argon2 agar waktu respons
   * sama dengan email terdaftar (cegah enumerasi akun lewat timing).
   */
  async verifyDummy(password: string): Promise<false> {
    this.dummyHash ??= this.hash('dummy-password-for-timing-1');
    await this.verify(await this.dummyHash, password);
    return false;
  }
}
