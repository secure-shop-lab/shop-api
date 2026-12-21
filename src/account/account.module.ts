import { Module } from '@nestjs/common';
import { AuthModule } from '../auth/auth.module.js';
import { AddressesController } from './addresses.controller.js';

@Module({ imports: [AuthModule], controllers: [AddressesController] })
export class AccountModule {}
