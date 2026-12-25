import { CanActivate, ExecutionContext, ForbiddenException, Injectable } from '@nestjs/common';
import { Request } from 'express';
import { PrismaService } from '../../prisma/prisma.service.js';

interface AdminRequest extends Request {
    user?: { id: string; role?: string };
}

@Injectable()
export class AdminGuard implements CanActivate {
    constructor(private readonly prisma: PrismaService) { }

    // JwtStrategy ekhon DB lookup kore na, tai role ekhane (shudhu admin route e) DB theke fresh ane.
    async canActivate(context: ExecutionContext): Promise<boolean> {
        const request = context.switchToHttp().getRequest<AdminRequest>();
        const userId = request.user?.id;

        const user = userId
            ? await this.prisma.user.findUnique({
                where: { id: userId },
                select: { role: true },
            })
            : null;

        if (user?.role !== 'ADMIN') {
            throw new ForbiddenException('Admin access required');
        }

        return true;
    }
}
